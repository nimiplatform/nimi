import { runDocumentAnalysis } from './document-analysis.js';
import { runLabFaceAnalysis } from './face-analysis.js';
import { runLabHandLandmarks, runLabNormalMap } from './image-analysis.js';
import { runSoundEffect } from './sound-effect.js';
import {runLabVisualJob} from './visual-jobs.js';
import { runTextRerank } from './text-rerank.js';
import { runLabSpeakerEmbedding } from './speaker-embedding.js';
import type { StudioCapabilityRuntimeHandlers } from '../../ai-studio-core/runtime-dispatcher.js';
import { runLabImageFaceSwap, runLabVideoFaceSwap } from './face-swap.js';
import { runLabUpscale } from './upscale.js';
import { runLabTextAnnotate } from './text-annotate.js';
import { runLabTextDecide } from './text-decide.js';
import { runLabTextExchange } from './text-exchange.js';

// Lab-only handlers. Direct AI Realtime and the video Session run from their
// own pages, because a Session is not a single request/result exchange.
export const labCapabilityTestRuntimeHandlers: StudioCapabilityRuntimeHandlers = Object.freeze({
  'video.portrait.animate':runLabVisualJob,
  'video.transform':runLabVisualJob,
  'audio.sound_effect.generate': runSoundEffect,
  'document.layout': runDocumentAnalysis,
  'document.ocr': runDocumentAnalysis,
  'vision.hand_landmarks': runLabHandLandmarks,
  'vision.face_track': runLabFaceAnalysis,
  'vision.head_reconstruct': runLabFaceAnalysis,
  'image.normal_map': runLabNormalMap,
  'text.rerank': runTextRerank,
  'audio.speaker.embed': runLabSpeakerEmbedding,
  'text.annotate': runLabTextAnnotate,
  'text.tools': runLabTextExchange,
  'text.decide': runLabTextDecide,
  'image.face_swap': runLabImageFaceSwap,
  'video.face_swap': runLabVideoFaceSwap,
  'image.upscale': runLabUpscale,
  'video.upscale': runLabUpscale,
});
