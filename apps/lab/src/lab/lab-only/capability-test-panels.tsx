import { LAB_SPEAKER_AUDIO_MAX_BYTES, LAB_SPEAKER_AUDIO_MIME_TYPES, isLabSpeakerAudio, type LabSpeakerEmbeddingParameters } from './speaker-embedding.js';
import { useRef, useState, type ReactNode } from 'react';
import { Button, SelectField, TextField, TextareaField } from '@nimiplatform/kit/ui';
import { Plus, Trash2, Upload } from 'lucide-react';

import {
  StudioParameterField,
  StudioParameterPanelFrame,
  type StudioParameterPanelProps,
} from '../../ai-studio-core/parameter-fields.js';
import { useTranslation } from '../../shell/i18n/index.js';
import { isLabFaceSource, type LabFaceAnalysisParameters } from './face-analysis.js';
import {
  LAB_FACE_SWAP_IMAGE_MIME_TYPES,
  LAB_FACE_SWAP_VIDEO_MIME_TYPE,
  isLabFaceSwapImage,
  isLabFaceSwapVideo,
  type LabImageFaceSwapParameters,
  type LabMediaFile,
  type LabVideoFaceSwapParameters,
} from './face-swap.js';
import {
  isDocumentPageImage,
  parseDocumentOcrLanguages,
  type DocumentPageInput,
} from './document-analysis.js';
import {
  LAB_IMAGE_ANALYSIS_MAX_BYTES,
  LAB_IMAGE_ANALYSIS_MIME_TYPES,
  isLabImageAnalysisSource,
  isValidLabNormalMapStrength,
  type LabHandLandmarksParameters,
  type LabNormalMapParameters,
} from './image-analysis.js';
import type { LabTextAnnotateParameters } from './text-annotate.js';
import { supportsLabTextExchange, type LabTextExchangeParameters } from './text-exchange.js';
import { LabReasoningControls } from './reasoning-controls.js';
import { isLabUpscaleSource, type LabUpscaleParameters } from './upscale.js';
import type { LabVisualParameters } from './visual-jobs.js';
import type {SoundEffectEvents} from './sound-effect-timeline.js';

export function LabSoundEffectPanel(props:StudioParameterPanelProps){
  const {t}=useTranslation(),value=props.parameters as SoundEffectEvents;
  return <Frame {...props}><StudioParameterField label={t('CapabilityTests.soundEffect.duration')}><TextField type="number" min={2} max={10} value={value.duration??3} disabled={props.disabled} onChange={e=>props.onChange({...value,duration:Number(e.currentTarget.value)})}/></StudioParameterField>
    <StudioParameterField label={t('CapabilityTests.soundEffect.events')}><TextareaField rows={3} value={value.timing??''} disabled={props.disabled} onChange={e=>props.onChange({...value,timing:e.currentTarget.value})}/></StudioParameterField>
    <p>{t('CapabilityTests.soundEffect.eventHint')}</p></Frame>;
}

const editOperations = ['style_transfer','virtual_tryon','subject_replacement','background_replacement','lip_sync'] as const;
export function LabVisualJobPanel(props: StudioParameterPanelProps) {
  const {t}=useTranslation();
  const value=props.parameters as LabVisualParameters, portrait=props.capabilityId==='video.portrait.animate';
  const set=(patch:Partial<LabVisualParameters>)=>props.onChange({...value,...patch});
  const locked=props.disabled || props.source==='local';
  const picker=(key:'source'|'audio'|'reference',label:string,accept:string)=><LabFilePicker read={selected => selected} label={t(label)} file={value[key]} accept={accept} disabled={locked}
    valid={file=>file.size>0 && accept.split(',').includes(file.type)} invalidMessage={t('CapabilityTests.visualJob.inputs')} onChange={file=>set({[key]:file})} />;
  return <Frame {...props}>
    {picker('source',portrait?'CapabilityTests.visualJob.portrait':'CapabilityTests.visualJob.video',portrait?'image/png,image/jpeg,image/webp':'video/mp4')}
    {!portrait && <StudioParameterField label={t('CapabilityTests.visualJob.operation')}><SelectField value={value.operation} disabled={locked}
      options={editOperations.map(v=>({value:v,label:t('CapabilityTests.visualJob.'+v)}))}
      onValueChange={v=>set({operation:v as LabVisualParameters['operation'],audio:undefined,reference:undefined})}/></StudioParameterField>}
    {(portrait || value.operation==='lip_sync') && picker('audio','CapabilityTests.visualJob.audio','audio/wav,audio/mpeg')}
    {!portrait && picker('reference',value.operation==='lip_sync'?'CapabilityTests.visualJob.identity':'CapabilityTests.visualJob.reference','image/png,image/jpeg,image/webp')}
    {portrait && <><StudioParameterField label={t('CapabilityTests.visualJob.cue')}><TextField value={value.cue??''} disabled={locked} onChange={e=>set({cue:e.currentTarget.value})}/></StudioParameterField>
      {value.cue && <><StudioParameterField label={t('CapabilityTests.visualJob.start')}><TextField type="number" min={0} value={value.cueStart??0} disabled={locked} onChange={e=>set({cueStart:Number(e.currentTarget.value)})}/></StudioParameterField>
      <StudioParameterField label={t('CapabilityTests.visualJob.end')}><TextField type="number" min={1} value={value.cueEnd??1} disabled={locked} onChange={e=>set({cueEnd:Number(e.currentTarget.value)})}/></StudioParameterField></>}</>}
  </Frame>;
}

function Frame(props: StudioParameterPanelProps & {
  readonly children: ReactNode;
  readonly localRouteOnly?: boolean;
  readonly primary?: ReactNode;
  readonly onReset?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <StudioParameterPanelFrame
      translate={(key, values) => t(key, values)}
      disabled={props.disabled}
      onReset={props.onReset ?? (() => props.onChange(props.contract.initial()))}
      primary={props.primary}
    >
      <div className="studio-parameters__stack">
        {props.children}
        {props.localRouteOnly ? <p className="text-sm opacity-70">{t('CapabilityTests.common.localRouteOnly')}</p> : null}
      </div>
    </StudioParameterPanelFrame>
  );
}

function localInputsLocked(props: StudioParameterPanelProps): boolean {
  return props.disabled || props.source === 'cloud' || props.source === 'external';
}

export function LabTextAnnotateParameterPanel(props: StudioParameterPanelProps) {
  const { t } = useTranslation();
  const parameters = props.parameters as LabTextAnnotateParameters;
  const update = (next: LabTextAnnotateParameters) => props.onChange(next);
  const documents = parameters.documents ?? [];
  const locked = localInputsLocked(props);
  return (
    <Frame {...props} localRouteOnly>
      <StudioParameterField label={t('CapabilityTests.textAnnotate.language')}>
        <TextField
          value={parameters.language ?? ''}
          disabled={locked}
          placeholder="en"
          onChange={(event) => update({ ...parameters, language: event.currentTarget.value.trim() })}
        />
      </StudioParameterField>
      <p className="text-sm opacity-70">{t('CapabilityTests.textAnnotate.languageHint')}</p>
      <StudioParameterField label={t('CapabilityTests.textAnnotate.additionalDocuments')}>
        <div className="studio-parameters__stack">
          {documents.map((value, index) => (
            <div className="studio-parameters__repeat" key={index}>
              <TextareaField
                rows={2}
                value={value}
                disabled={locked}
                aria-label={t('CapabilityTests.textAnnotate.documentLabel', { index: index + 2 })}
                onChange={(event) => update({ ...parameters, documents: documents.map((entry, itemIndex) => itemIndex === index ? event.currentTarget.value : entry) })}
              />
              <Button type="button" tone="ghost" size="sm" disabled={locked} onClick={() => update({ ...parameters, documents: documents.filter((_, itemIndex) => itemIndex !== index) })} aria-label={t('CapabilityTests.textAnnotate.removeDocument', { index: index + 2 })}>
                <Trash2 size={14} aria-hidden="true" />
              </Button>
            </div>
          ))}
          <Button type="button" tone="ghost" size="sm" disabled={locked || documents.length >= 63} leadingIcon={<Plus size={14} aria-hidden="true" />} onClick={() => update({ ...parameters, documents: [...documents, ''] })}>
            {t('CapabilityTests.textAnnotate.addDocument')}
          </Button>
        </div>
      </StudioParameterField>
    </Frame>
  );
}

type FilePickerProps<T> = {
  readonly label: string;
  readonly accept: string;
  readonly file?: T;
  readonly disabled: boolean;
  readonly valid: (file: T) => boolean;
  readonly invalidMessage: string;
  readonly maxSizeBytes?: number;
  readonly onChange: (file: T | undefined) => void;
};

function MediaFilePicker(props: FilePickerProps<LabMediaFile>) {
  return <LabFilePicker {...props} read={async selected => ({
    name: selected.name, mimeType: selected.type, sizeBytes: selected.size,
    bytes: new Uint8Array(await selected.arrayBuffer()),
  })} />;
}

function LabFilePicker<T extends { readonly name: string; readonly sizeBytes?: number; readonly size?: number; readonly mimeType?: string; readonly type?: string }>({
  label,
  accept,
  file,
  disabled,
  valid,
  invalidMessage,
  maxSizeBytes,
  onChange,
  read,
}: FilePickerProps<T> & { readonly read: (file: File) => T | Promise<T> }) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  return (
    <StudioParameterField label={label}>
      <input
        ref={inputRef}
        hidden
        type="file"
        accept={accept}
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!selected) return;
          if (maxSizeBytes !== undefined && selected.size > maxSizeBytes) {
            setError(invalidMessage);
            return;
          }
          void Promise.resolve(read(selected)).then((next) => {
            if (!valid(next)) {
              setError(invalidMessage);
              return;
            }
            setError('');
            onChange(next);
          }, (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
        }}
      />
      <div className="studio-parameters__repeat">
        <Button type="button" tone="secondary" size="sm" disabled={disabled} leadingIcon={<Upload size={14} aria-hidden="true" />} onClick={() => inputRef.current?.click()}>
          {t('CapabilityTests.faceSwap.choose')}
        </Button>
        {file ? (
          <Button type="button" tone="ghost" size="sm" disabled={disabled} onClick={() => onChange(undefined)} aria-label={t('CapabilityTests.faceSwap.clear', { name: file.name })}>
            <Trash2 size={14} aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      <span className="text-sm opacity-70">
        {file ? t('CapabilityTests.faceSwap.selected', { name: file.name, type: file.mimeType ?? file.type, size: file.sizeBytes ?? file.size }) : t('CapabilityTests.faceSwap.noneSelected')}
      </span>
      {error ? <span role="alert">{error}</span> : null}
    </StudioParameterField>
  );
}

export function LabDocumentPageParameterPanel(props: StudioParameterPanelProps) {
  const { t } = useTranslation();
  const parameters = props.parameters as DocumentPageInput;
  const locked = localInputsLocked(props);
  const ocr = props.capabilityId === 'document.ocr';
  const languageCheck = ocr ? parseDocumentOcrLanguages(parameters.languages) : null;
  return (
    <Frame {...props} localRouteOnly>
      <MediaFilePicker
        label={t('CapabilityTests.documentPage.page')} accept="image/png,image/jpeg" file={parameters.page}
        disabled={locked} maxSizeBytes={32 * 1024 * 1024}
        valid={isDocumentPageImage}
        invalidMessage={t('CapabilityTests.documentPage.choose')}
        onChange={page => props.onChange(page ? { ...parameters, page } : { ...(parameters.languages !== undefined ? { languages: parameters.languages } : {}) })}
      />
      {ocr && (
        <StudioParameterField label={t('CapabilityTests.documentPage.languages')}>
          <TextField disabled={locked} value={parameters.languages ?? ''} placeholder="eng, chi_sim"
            onChange={event => props.onChange({ ...parameters, languages: event.currentTarget.value })} />
          <p className="text-sm opacity-70">{t('CapabilityTests.documentPage.languagesHint')}</p>
          {languageCheck && !languageCheck.ok ? <span role="alert">{t(languageCheck.messageKey)}</span> : null}
        </StudioParameterField>
      )}
    </Frame>
  );
}

export function LabFaceAnalysisParameterPanel(props: StudioParameterPanelProps) {
  const { t } = useTranslation();
  const { source } = props.parameters as LabFaceAnalysisParameters;
  const tracking = props.capabilityId === 'vision.face_track';
  const keys = tracking ? 'CapabilityTests.faceTrack' : 'CapabilityTests.headReconstruct';
  return (
    <Frame {...props}>
      <LabFilePicker
        label={t(`${keys}.source`)}
        accept={tracking ? 'video/mp4' : 'image/png,image/jpeg'}
        file={source}
        disabled={localInputsLocked(props)}
        read={file => file}
        valid={file => isLabFaceSource(file, tracking)}
        invalidMessage={t(`${keys}.choose`)}
        onChange={file => props.onChange(file ? { source: file } : {})}
      />
      <p className="text-sm opacity-70">{t(`${keys}.requirements`)}</p>
    </Frame>
  );
}

export function LabHandLandmarksParameterPanel(props: StudioParameterPanelProps) {
  const { t } = useTranslation();
  const parameters = props.parameters as LabHandLandmarksParameters;
  const locked = localInputsLocked(props);
  return (
    <Frame {...props} localRouteOnly>
      <MediaFilePicker
        label={t('CapabilityTests.imageAnalysis.source')}
        accept={LAB_IMAGE_ANALYSIS_MIME_TYPES.join(',')}
        file={parameters.image}
        disabled={locked}
        maxSizeBytes={LAB_IMAGE_ANALYSIS_MAX_BYTES}
        valid={isLabImageAnalysisSource}
        invalidMessage={t('CapabilityTests.imageAnalysis.invalidImage')}
        onChange={(image) => props.onChange(image ? { image } : {})}
      />
      <p className="text-sm opacity-70">{t('CapabilityTests.handLandmarks.imageHint')}</p>
    </Frame>
  );
}

export function LabNormalMapParameterPanel(props: StudioParameterPanelProps) {
  const { t } = useTranslation();
  const parameters = props.parameters as LabNormalMapParameters;
  const locked = localInputsLocked(props);
  const strengthValid = isValidLabNormalMapStrength(parameters.strength);
  const update = (patch: Partial<LabNormalMapParameters>) => {
    const next: LabNormalMapParameters = { ...parameters, ...patch };
    if (!next.image) delete next.image;
    if (!next.convention) delete next.convention;
    if (next.strength === undefined) delete next.strength;
    props.onChange(next);
  };
  return (
    <Frame {...props} localRouteOnly>
      <MediaFilePicker
        label={t('CapabilityTests.imageAnalysis.source')}
        accept={LAB_IMAGE_ANALYSIS_MIME_TYPES.join(',')}
        file={parameters.image}
        disabled={locked}
        maxSizeBytes={LAB_IMAGE_ANALYSIS_MAX_BYTES}
        valid={isLabImageAnalysisSource}
        invalidMessage={t('CapabilityTests.imageAnalysis.invalidImage')}
        onChange={(image) => update({ image })}
      />
      <StudioParameterField label={t('CapabilityTests.normalMap.convention')}>
        <SelectField
          value={parameters.convention ?? 'default'}
          disabled={locked}
          options={[
            { value: 'default', label: t('CapabilityTests.normalMap.conventionDefault') },
            { value: 'opengl', label: t('CapabilityTests.normalMap.conventionOpenGL') },
            { value: 'directx', label: t('CapabilityTests.normalMap.conventionDirectX') },
          ]}
          onValueChange={(value) => update({ convention: value === 'opengl' || value === 'directx' ? value : undefined })}
        />
      </StudioParameterField>
      <StudioParameterField label={t('CapabilityTests.normalMap.strength')}>
        <TextField
          type="number"
          min={0.1}
          max={2}
          step={0.1}
          value={parameters.strength ?? ''}
          placeholder="1"
          disabled={locked}
          onChange={(event) => update({
            strength: event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value),
          })}
        />
        {!strengthValid ? <span role="alert">{t('CapabilityTests.normalMap.invalidStrength')}</span> : null}
      </StudioParameterField>
      <p className="text-sm opacity-70">{t('CapabilityTests.normalMap.imageHint')}</p>
    </Frame>
  );
}

export function LabImageFaceSwapParameterPanel(props: StudioParameterPanelProps) {
  const { t } = useTranslation();
  const parameters = props.parameters as LabImageFaceSwapParameters;
  const set = (patch: Partial<LabImageFaceSwapParameters>) => {
    const next: LabImageFaceSwapParameters = { ...parameters, ...patch };
    if (!next.reference) delete next.reference;
    if (!next.target) delete next.target;
    props.onChange(next);
  };
  const locked = localInputsLocked(props);
  return (
    <Frame {...props} localRouteOnly>
      <MediaFilePicker label={t('StudioResults.faceSwap.role.reference-image')} accept={LAB_FACE_SWAP_IMAGE_MIME_TYPES.join(',')} file={parameters.reference} disabled={locked} valid={isLabFaceSwapImage} invalidMessage={t('CapabilityTests.faceSwap.imageFileInvalid')} onChange={(reference) => set({ reference })} />
      <MediaFilePicker label={t('StudioResults.faceSwap.role.target-image')} accept={LAB_FACE_SWAP_IMAGE_MIME_TYPES.join(',')} file={parameters.target} disabled={locked} valid={isLabFaceSwapImage} invalidMessage={t('CapabilityTests.faceSwap.imageFileInvalid')} onChange={(target) => set({ target })} />
      <p className="text-sm opacity-70">{t('CapabilityTests.faceSwap.imageHint')}</p>
    </Frame>
  );
}

export function LabImageUpscaleParameterPanel(props: StudioParameterPanelProps) {
  return <LabUpscaleParameterPanel {...props} video={false} />;
}

export function LabVideoUpscaleParameterPanel(props: StudioParameterPanelProps) {
  return <LabUpscaleParameterPanel {...props} video />;
}

function LabUpscaleParameterPanel(props: StudioParameterPanelProps & { readonly video: boolean }) {
  const { t } = useTranslation();
  const parameters = props.parameters as LabUpscaleParameters;
  const cloud = props.video && props.source === 'cloud';
  const locked = props.disabled || (!props.video && props.source === 'cloud');
  const selected = props.effectiveSelection;
  const resource = selected?.resource;
  const profile = selected?.capabilityProfile ?? (resource?.oneofKind === 'cloud' ? resource.cloud.target.capabilityProfile : undefined);
  const resolutions = profile?.detail?.oneofKind === 'video' ? profile.detail.video.supportedResolutions : [];
  const update = (patch: Partial<LabUpscaleParameters>) => {
    const next = { ...parameters, ...patch };
    if (!next.source) delete next.source;
    if (next.seed === undefined) delete next.seed;
    props.onChange(next);
  };
  return (
      <Frame {...props} localRouteOnly={!props.video}>
      <LabFilePicker read={selected => selected} label={t('CapabilityTests.upscale.source')} accept={props.video ? 'video/mp4' : 'image/png,image/jpeg'} file={parameters.source} disabled={locked} valid={(file) => isLabUpscaleSource(file, props.video, cloud)} invalidMessage={t('CapabilityTests.upscale.invalidInput')} onChange={(source) => update({ source, ...(source ? { sourceUrl: undefined } : {}) })} />
      {cloud ? <StudioParameterField label={t('CapabilityTests.visualJob.resolution')}>
        <label>{t('CapabilityTests.visualJob.sourceUrl')}<TextField type="url" value={parameters.sourceUrl??''} disabled={locked} onChange={e=>update({sourceUrl:e.currentTarget.value, ...(e.currentTarget.value ? { source: undefined } : {})})}/></label>
        <SelectField aria-label={t('CapabilityTests.visualJob.resolution')} disabled={locked || !resolutions.length}
          value={resolutions.includes(parameters.targetResolution ?? '') ? parameters.targetResolution : ''}
          options={[{ value: '', label: t('CapabilityTests.upscale.chooseResolution') }, ...resolutions.map(value => ({ value, label: value }))]}
          onValueChange={targetResolution => update({ targetResolution })}/>
      </StudioParameterField> : <><StudioParameterField label={t('CapabilityTests.upscale.scale')}>
        <SelectField value={String(parameters.scale)} disabled={locked} options={[{ value: '2', label: '2×' }, { value: '4', label: '4×' }]} onValueChange={(value) => update({ scale: value === '4' ? 4 : 2 })} />
      </StudioParameterField>
      <StudioParameterField label={t('CapabilityTests.upscale.seed')}>
        <TextField type="number" min={0} max={2147483647} value={parameters.seed ?? ''} placeholder="42" disabled={locked} onChange={(event) => update({ seed: event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value) })} />
      </StudioParameterField>
      <p className="text-sm opacity-70">{t(props.video ? 'CapabilityTests.upscale.videoHint' : 'CapabilityTests.upscale.imageHint')}</p></>}
    </Frame>
  );
}

export function LabVideoFaceSwapParameterPanel(props: StudioParameterPanelProps) {
  const { t } = useTranslation();
  const parameters = props.parameters as LabVideoFaceSwapParameters;
  const set = (patch: Partial<LabVideoFaceSwapParameters>) => {
    const next: LabVideoFaceSwapParameters = { ...parameters, ...patch };
    if (!next.reference) delete next.reference;
    if (!next.target) delete next.target;
    props.onChange(next);
  };
  const locked = localInputsLocked(props);
  return (
    <Frame {...props} localRouteOnly>
      <MediaFilePicker label={t('StudioResults.faceSwap.role.reference-image')} accept={LAB_FACE_SWAP_IMAGE_MIME_TYPES.join(',')} file={parameters.reference} disabled={locked} valid={isLabFaceSwapImage} invalidMessage={t('CapabilityTests.faceSwap.imageFileInvalid')} onChange={(reference) => set({ reference })} />
      <MediaFilePicker label={t('StudioResults.faceSwap.role.target-video')} accept={LAB_FACE_SWAP_VIDEO_MIME_TYPE} file={parameters.target} disabled={locked} valid={isLabFaceSwapVideo} invalidMessage={t('CapabilityTests.faceSwap.videoFileInvalid')} onChange={(target) => set({ target })} />
      <StudioParameterField label={t('CapabilityTests.faceSwap.policyLabel')}>
        <SelectField
          value={parameters.noFacePolicy}
          placeholder={t('CapabilityTests.faceSwap.policyPlaceholder')}
          disabled={locked}
          options={[
            { value: 'fail', label: t('StudioResults.faceSwap.policies.fail') },
            { value: 'preserve-frame', label: t('StudioResults.faceSwap.policies.preserve-frame') },
          ]}
          onValueChange={(value) => set({ noFacePolicy: value === 'preserve-frame' ? 'preserve-frame' : 'fail' })}
        />
      </StudioParameterField>
      <p className="text-sm opacity-70">{t('CapabilityTests.faceSwap.videoHint')}</p>
    </Frame>
  );
}

export function LabTextExchangeParameterPanel(props: StudioParameterPanelProps) {
  const { t } = useTranslation();
  const parameters = props.parameters as LabTextExchangeParameters;
  const parametersRef = useRef(parameters);
  parametersRef.current = parameters;
  const scenario = parameters.scenario === 'structured-output' || parameters.scenario === 'json-object' ? parameters.scenario : 'tool-call';
  const delivery = parameters.delivery === 'stream' ? 'stream' : 'sync';
  const resource = props.effectiveSelection?.resource;
  const textProfile = props.effectiveSelection?.capabilityProfile?.detail?.oneofKind === 'text'
    ? props.effectiveSelection.capabilityProfile.detail.text
    : undefined;
  const activeBehaviorKind = scenario === 'tool-call' ? 'tool-use' : 'structured-output';
  const activeCombinationSupported = supportsLabTextExchange(props.effectiveSelection, scenario, delivery);
  const behaviorState = textProfile
    ? activeCombinationSupported
      ? 'configured'
      : resource?.oneofKind !== 'cloud' && props.effectiveSelection?.verificationState === 'unverified'
        ? 'ambiguous'
        : 'unavailable'
    : resource
      ? 'unobserved'
      : '';
  const behaviorSummary = behaviorState
    ? t(`CapabilityTests.textTools.behaviorStatus.${behaviorState}`, {
        behavior: t(`CapabilityTests.textTools.behaviors.${activeBehaviorKind}`),
      })
    : '';
  const primary = (
    <div className="studio-parameters__stack">
      <StudioParameterField label={t('CapabilityTests.textTools.scenario')}>
        <SelectField
          value={scenario}
          disabled={props.disabled}
          options={[
            { value: 'tool-call', label: t('CapabilityTests.textTools.toolScenario') },
            { value: 'json-object', label: t('CapabilityTests.textTools.jsonObjectScenario') },
            { value: 'structured-output', label: t('CapabilityTests.textTools.structuredScenario') },
          ]}
          onValueChange={(value) => props.onChange({ ...parameters, scenario: value === 'structured-output' || value === 'json-object' ? value : 'tool-call', delivery })}
        />
      </StudioParameterField>
      <StudioParameterField label={t('CapabilityTests.textTools.delivery')}>
        <SelectField
          value={delivery}
          disabled={props.disabled}
          options={[
            { value: 'sync', label: t('CapabilityTests.textTools.syncDelivery') },
            { value: 'stream', label: t('CapabilityTests.textTools.streamDelivery') },
          ]}
          onValueChange={(value) => props.onChange({ ...parameters, scenario, delivery: value === 'stream' ? 'stream' : 'sync' })}
        />
      </StudioParameterField>
      <p className="text-sm opacity-70">{t(scenario === 'tool-call' ? 'CapabilityTests.textTools.toolHint' : scenario === 'json-object' ? 'CapabilityTests.textTools.jsonObjectHint' : 'CapabilityTests.textTools.structuredHint')}</p>
      {behaviorSummary ? (
        <p className="studio-parameters__note" role="status" data-testid="lab-text-behavior-status">{behaviorSummary}</p>
      ) : null}
    </div>
  );
  return (
    <Frame {...props} primary={primary} onReset={() => props.onChange({ scenario, delivery })}>
      <LabReasoningControls
        value={parameters.reasoning}
        disabled={props.disabled}
        onChange={(reasoning) => {
          const next: LabTextExchangeParameters = { ...parametersRef.current, reasoning };
          if (reasoning === undefined) delete next.reasoningDraftInvalid;
          props.onChange(next);
        }}
        onValidityChange={(valid) => {
          const current = parametersRef.current;
          const nextInvalid = valid ? undefined : true;
          if (current.reasoningDraftInvalid === nextInvalid) return;
          const next: LabTextExchangeParameters = { ...current };
          if (nextInvalid) next.reasoningDraftInvalid = true;
          else delete next.reasoningDraftInvalid;
          props.onChange(next);
        }}
      />
    </Frame>
  );
}

export function LabSpeakerEmbeddingParameterPanel(props: StudioParameterPanelProps) {
  const { t } = useTranslation();
  const parameters = props.parameters as LabSpeakerEmbeddingParameters;
  return <Frame {...props} localRouteOnly>
    <MediaFilePicker label={t('CapabilityTests.speakerEmbedding.inputTitle')} accept={LAB_SPEAKER_AUDIO_MIME_TYPES.join(',')}
      maxSizeBytes={LAB_SPEAKER_AUDIO_MAX_BYTES}
      file={parameters.audio} disabled={localInputsLocked(props)} valid={isLabSpeakerAudio}
      invalidMessage={t('CapabilityTests.speakerEmbedding.inputInvalid')}
      onChange={audio => props.onChange(audio ? { audio } : {})} />
    <p className="text-sm opacity-70">{t('CapabilityTests.speakerEmbedding.inputNote')}</p>
  </Frame>;
}
