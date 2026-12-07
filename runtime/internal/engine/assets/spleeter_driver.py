"""Nimi's fixed Spleeter v1.4.0 checkpoint inference adapter.

Deezer's serialized U-nets remain unchanged. DSP follows the fixed official
c8854001ac8acad34a9bc2bd15f28475541828b1 model builder, including inference
learning phase, zero-prefixed periodic Hann STFT, ratio masks and exact crop.
MIT copyright/permission is retained in spleeter_LICENSE. This adapter has no
Estimator, training, network model provider, arbitrary loader or output pool.
"""
import argparse
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import re
import struct
import sys
import sysconfig

os.environ['CUDA_VISIBLE_DEVICES'] = '-1'
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '2'
PROTOCOL = 'nimi-spleeter-tf-checkpoint/1'
CODE_COMMIT = 'c8854001ac8acad34a9bc2bd15f28475541828b1'

# @nimi-authority: rule.nimi.runtime.ai-provider.spleeter-local-separation
# Selected-asset content integrity is verified by the Go Execution Host before
# launch. This driver validates 2/4-stem TensorFlow checkpoint file layout and
# graph/variable structure without locking to official sample file SHAs.
REQUIRED_CHECKPOINT_FILES = ('checkpoint', 'model.index', 'model.meta')
DATA_SHARD_PATTERN = re.compile(r'^model\.data-(\d+)-of-(\d+)$')

def tensorflow_cpu():
 import tensorflow as tf
 if tf.__version__ != '2.21.0': raise ValueError('TensorFlow version differs from fixed profile')
 tf.config.set_visible_devices([], 'GPU')
 return tf

def probe_environment():
 tf = tensorflow_cpu()
 allocation = tf.constant([1.0])
 if 'CPU' not in allocation.device or float(allocation.numpy()[0]) != 1.0: raise ValueError('CPU allocation failed')
 print(json.dumps({'python_version': platform.python_version(), 'platform_tuple': 'windows/amd64',
 'python_cache_tag': sys.implementation.cache_tag, 'python_soabi': sysconfig.get_config_var('SOABI') or '',
 'python_platform': sys.platform, 'python_machine': platform.machine(), 'python_pointer_bits': struct.calcsize('P')*8,
 'accelerator_plane': 'cpu', 'torch_version': '', 'cuda_abi': '', 'device': 'cpu', 'allocation': 1,
 'tensorflow_version': tf.__version__, 'installed_distributions': sorted(
 {d.metadata['Name'] for d in importlib.metadata.distributions() if d.metadata.get('Name')})}))

def verify_model(root, group):
 if group not in (2, 4): raise ValueError('Spleeter group is unsupported')
 if root.is_symlink() or not root.is_dir(): raise ValueError('Checkpoint root must be a regular directory')
 for name in REQUIRED_CHECKPOINT_FILES:
  path = root / name
  if path.is_symlink() or not path.is_file() or path.stat().st_size <= 0:
   raise ValueError('Checkpoint structure file missing or invalid: ' + name)
 shard_total = None
 seen_shards = set()
 for entry in root.iterdir():
  if entry.name.lower().endswith('.onnx'):
   raise ValueError('Checkpoint must be TensorFlow format, not ONNX')
  match = DATA_SHARD_PATTERN.match(entry.name)
  if not match: continue
  if entry.is_symlink() or not entry.is_file() or entry.stat().st_size <= 0:
   raise ValueError('Checkpoint data shard is invalid: ' + entry.name)
  shard_idx, total = int(match.group(1)), int(match.group(2))
  if total < 1 or shard_idx < 0 or shard_idx >= total:
   raise ValueError('Checkpoint data shard index is invalid: ' + entry.name)
  if shard_total is None: shard_total = total
  elif shard_total != total: raise ValueError('Checkpoint data shard count is inconsistent')
  seen_shards.add(shard_idx)
 if shard_total is None or len(seen_shards) != shard_total:
  raise ValueError('Checkpoint data shards are incomplete')

def write_float_wav(path, value):
 import numpy as np
 if value.dtype != np.float32 or value.ndim != 2 or value.shape[1] != 2 or not np.isfinite(value).all(): raise ValueError('Stem is not finite stereo float32')
 data = value.astype('<f4', copy=False).tobytes()
 with path.open('xb') as stream:
  stream.write(struct.pack('<4sI4s4sIHHIIHHH4sII4sI', b'RIFF',50+len(data),b'WAVE',b'fmt ',18,3,2,44100,44100*8,8,32,0,b'fact',4,value.shape[0],b'data',len(data)))
  stream.write(data)

def separate(root, group, source, output):
 import numpy as np
 import soundfile as sf
 verify_model(root, group)
 wave, rate = sf.read(source, dtype='float32', always_2d=True)
 n = wave.shape[0]
 if rate != 44100 or wave.shape[1] != 2 or n < 1 or n > 600*44100 or not np.isfinite(wave).all(): raise ValueError('Source is outside canonical 44100Hz stereo bounds')
 if not output.is_dir(): raise ValueError('Output directory must be captured staging')
 stems = ['vocals','accompaniment'] if group == 2 else ['vocals','drums','bass','other']
 tf = tensorflow_cpu()
 graph = tf.Graph()
 with graph.as_default():
  saver = tf.compat.v1.train.import_meta_graph(str(root/'model.meta'), clear_devices=True)
  variables = tf.compat.v1.global_variables()
  reader = tf.train.load_checkpoint(str(root/'model'))
  shapes = reader.get_variable_to_shape_map(); dtypes = reader.get_variable_to_dtype_map()
  if len(variables) != (149 if group == 2 else 297) or len(shapes) != len(variables): raise ValueError('Checkpoint variable set differs')
  for variable in variables:
   name = variable.name.removesuffix(':0')
   if name not in shapes or variable.shape.as_list() != shapes[name] or variable.dtype.base_dtype != dtypes[name]: raise ValueError('Checkpoint variable incompatible: '+name)
  feature = graph.get_tensor_by_name('strided_slice_3:0')
  phase = graph.get_tensor_by_name('keras_learning_phase:0')
  predictions = [graph.get_tensor_by_name(stem+'_spectrogram/mul:0') for stem in stems]
  if feature.shape.as_list() != [None,512,1024,2] or feature.dtype != tf.float32 or phase.dtype != tf.bool: raise ValueError('Captured inference interface differs')
  # Only the checkpoint's restored U-net subgraph is executed. Its obsolete
  # full-waveform graph is not used; the fixed current official DSP is below.
  inp = tf.compat.v1.placeholder(tf.float32,[None,2],name='nimi_source')
  padded = tf.concat([tf.zeros((4096,2)),inp],0)
  hann = lambda length,dtype: tf.signal.hann_window(length,periodic=True,dtype=dtype)
  stft = tf.transpose(tf.signal.stft(tf.transpose(padded),4096,1024,window_fn=hann,pad_end=True),[1,2,0])
  predicted = [tf.compat.v1.placeholder(tf.float32,[None,512,1024,2],name='nimi_prediction_'+stem) for stem in stems]
  denominator = tf.add_n([tf.square(value) for value in predicted])+1e-10
  outputs=[]
  for value in predicted:
   mask=(tf.square(value)+(1e-10/len(stems)))/denominator
   mask=tf.pad(mask,[[0,0],[0,0],[0,1025],[0,0]])
   mask=tf.reshape(mask,[-1,2049,2])[:tf.shape(stft)[0]]
   masked=tf.cast(mask,tf.complex64)*stft
   inverse=tf.signal.inverse_stft(tf.transpose(masked,[2,0,1]),4096,1024,window_fn=hann)*(2.0/3.0)
   outputs.append(tf.transpose(inverse)[4096:4096+tf.shape(inp)[0]])
  config=tf.compat.v1.ConfigProto(device_count={'GPU':0},intra_op_parallelism_threads=2,inter_op_parallelism_threads=1)
  with tf.compat.v1.Session(graph=graph,config=config) as session:
   saver.restore(session,str(root/'model'))
   if len(session.run(tf.compat.v1.report_uninitialized_variables())): raise ValueError('Checkpoint restore left uninitialized variables')
   spectra=session.run(stft,{inp:wave})
   padding=(-spectra.shape[0])%512
   features=np.abs(np.pad(spectra,((0,padding),(0,0),(0,0))).reshape(-1,512,2049,2)[:,:,:1024,:]).astype(np.float32)
   blocks=[[] for _ in stems]
   for block in features:
    values=session.run(predictions,{feature:block[None],phase:False})
    for saved,value in zip(blocks,values):
     if value.shape!=(1,512,1024,2) or value.dtype!=np.float32 or not np.isfinite(value).all(): raise ValueError('Native network result is invalid')
     saved.append(value)
   arrays=session.run(outputs,{inp:wave,**{p:np.concatenate(v) for p,v in zip(predicted,blocks)}})
   for stem,value in zip(stems,arrays):
    if value.shape!=(n,2): raise ValueError('Stem did not preserve full source frame count')
    write_float_wav(output/(stem+'.wav'),value)
 manifest={'protocol':PROTOCOL,'group':group,'sample_rate':44100,'channels':2,'frames':n,'stems':stems}
 path=output/'result.json'
 with path.open('x',encoding='utf-8') as stream: json.dump(manifest,stream,separators=(',',':'))

if __name__ == '__main__':
 parser=argparse.ArgumentParser();parser.add_argument('--model-root',required=True);parser.add_argument('--group',type=int,choices=[2,4],required=True);parser.add_argument('--audio',required=True);parser.add_argument('--output-dir',required=True)
 args=parser.parse_args()
 try: separate(Path(args.model_root),args.group,Path(args.audio),Path(args.output_dir))
 except Exception as error:
  print('spleeter inference failed: '+str(error),file=sys.stderr);sys.exit(1)
