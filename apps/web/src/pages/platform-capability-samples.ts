import type { LandingLocale } from '../landing/i18n/locale.js';

export const PLATFORM_CAPABILITIES = {
  text: ['text.generate', 'text.embed', 'text.decide', 'text.annotate'],
  visual: [
    'image.generate',
    'image.upscale',
    'image.face_swap',
    'vision.locate',
    'video.generate',
    'video.upscale',
    'video.face_swap',
  ],
  audio: [
    'audio.synthesize',
    'audio.transcribe',
    'voice.create',
    'audio.speaker.embed',
    'audio.separate',
    'audio.voice.convert',
    'music.generate',
    'music.transcribe',
  ],
  realtime: ['realtime.interact'],
} as const;

export type CapabilityGroup = keyof typeof PLATFORM_CAPABILITIES;
export type CapabilityId = typeof PLATFORM_CAPABILITIES[CapabilityGroup][number];

type Localized = Readonly<Record<LandingLocale, string>>;

export type CapabilityAppRef = Readonly<{
  name: Localized;
  icon: string;
}>;

export type CapabilitySample = Readonly<{
  tagline: Localized;
  diagramIn: Localized;
  diagramOut: Localized;
  sampleKind: 'lab' | 'runtime';
  useCase?: Localized;
  input: Localized;
  result: Localized;
  facts?: readonly { label: Localized; value: string | Localized }[];
  usedApps: readonly CapabilityAppRef[];
}>;

const APP_ZHIYU: CapabilityAppRef = { name: { zh: '织羽', en: 'Zhiyu' }, icon: '/demo/zhiyu-icon.png' };
const APP_VANE: CapabilityAppRef = { name: { zh: 'Vane', en: 'Vane' }, icon: '/demo/vane-icon.png' };
const APP_VIDEOLINGO: CapabilityAppRef = { name: { zh: 'VideoLingo', en: 'VideoLingo' }, icon: '/demo/videolingo-icon.png' };
const APP_VOICESTUDIO: CapabilityAppRef = { name: { zh: 'VoiceStudio', en: 'VoiceStudio' }, icon: '/demo/voicestudio-icon.png' };
const APP_OVERTONE: CapabilityAppRef = { name: { zh: 'Overtone', en: 'Overtone' }, icon: '/demo/overtone-icon.png' };
const APP_OPENMONTAGE: CapabilityAppRef = { name: { zh: 'OpenMontage', en: 'OpenMontage' }, icon: '/demo/openmontage-icon.png' };
const APP_MONEYPRINTER: CapabilityAppRef = { name: { zh: 'MoneyPrinter', en: 'MoneyPrinter' }, icon: '/demo/moneyprinter-icon.png' };
const APP_OPENWHISPR: CapabilityAppRef = { name: { zh: 'OpenWhispr', en: 'OpenWhispr' }, icon: '/demo/openwhispr-icon.png' };
const APP_ODDBUREAU: CapabilityAppRef = { name: { zh: '奇物局', en: 'Odd Bureau' }, icon: '/demo/odd-bureau-icon.png' };
const APP_PERSONA: CapabilityAppRef = { name: { zh: 'Persona Studio', en: 'Persona Studio' }, icon: '/demo/persona-studio-icon.png' };
const APP_POLYAGENT: CapabilityAppRef = { name: { zh: 'PolyAgent', en: 'PolyAgent' }, icon: '/demo/polyagent-icon.png' };
const APP_NOTEBOOK: CapabilityAppRef = { name: { zh: 'Open Notebook', en: 'Open Notebook' }, icon: '/demo/open-notebook-icon.png' };
const APP_PARENTOS: CapabilityAppRef = { name: { zh: 'ParentOS', en: 'ParentOS' }, icon: '/demo/parentos-icon.png' };

export const CAPABILITY_SAMPLES: Readonly<Record<CapabilityId, CapabilitySample>> = {
  'text.generate': {
    tagline: {
      zh: '同时处理文字、图片与音视频，支持推理过程、结构化 JSON 输出和工具调用。',
      en: 'Handles text, images, audio and video, with reasoning output, structured JSON and up to 64 tools.',
    },
    diagramIn: { zh: '图片 / 音视频 / 提问', en: 'Photo / Media / Prompt' },
    diagramOut: { zh: '流式回答与工具调用', en: 'Streamed Reply & JSON' },
    sampleKind: 'lab',
    input: {
      zh: '发送一张桌面照片，请模型描述画面中主要物体的材质与细节。',
      en: 'Send a desk photo and ask for a natural description of the main object.',
    },
    result: {
      zh: '识别出橙色陶瓷马克杯的颜色、釉面质感与弧形杯把。',
      en: 'Identified the ceramic mug’s bright orange glaze and curved handle.',
    },
    usedApps: [APP_ZHIYU, APP_VANE, APP_NOTEBOOK],
  },
  'text.embed': {
    tagline: {
      zh: '将笔记和对话转换为语义向量，按意思而不是精确字面来检索资料。',
      en: 'Converts notes and chats into embeddings so apps can search by meaning rather than exact keywords.',
    },
    diagramIn: { zh: '4 篇日常笔记与提问', en: '4 Notes & Plain Query' },
    diagramOut: { zh: '按语义排序的结果', en: 'Ranked Semantic Match' },
    sampleKind: 'lab',
    input: {
      zh: '索引 4 篇不同主题的资料，用日常提问找出语义最接近的一篇。',
      en: 'Index four documents and search in plain language to find the closest match.',
    },
    result: {
      zh: '即使没有完全相同的关键词，关于本地隐私的笔记仍排在第一位。',
      en: 'The note on local AI privacy ranked first even without exact keyword overlap.',
    },
    facts: [
      { label: { zh: '向量维度', en: 'Dimensions' }, value: '768' },
      { label: { zh: '首位匹配分', en: 'Top match' }, value: '0.7590' },
    ],
    usedApps: [APP_VANE, APP_NOTEBOOK, APP_ZHIYU],
  },
  'text.decide': {
    tagline: {
      zh: '在给定选项中输出各方案的置信度评分，帮助应用做出稳定一致的选择。',
      en: 'Scores confidence weights across defined options so apps can make consistent choices.',
    },
    diagramIn: { zh: '当前场景 + 3 个备选', en: 'Scenario + 3 Options' },
    diagramOut: { zh: '各选项置信度与首选', en: 'Confidence Scores & Top Pick' },
    sampleKind: 'runtime',
    useCase: {
      zh: '适合需要“多选一”的判断场景：例如在隐私与速度之间选择执行方式、排序多步任务，或在效率与游戏应用里保持一致决策。',
      en: 'Fits cases where an app needs a clear pick among defined choices—such as balancing privacy against speed, ordering multi-step tasks, or keeping game and workflow decisions consistent.',
    },
    input: {
      zh: '提供当前场景与三个备选方案，由模型评估每个方案的推荐把握度。',
      en: 'Provide the current scenario and candidate choices to score confidence weights.',
    },
    result: {
      zh: '为三个选项返回合计 100% 的置信度评分，并标出得分最高的方案。',
      en: 'Returns confidence scores summing to 100% and highlights the top-scoring option.',
    },
    usedApps: [APP_POLYAGENT],
  },
  'text.annotate': {
    tagline: {
      zh: '在本地离线分析 8 种语言的词性、句法结构与自然断句，适合双语字幕处理。',
      en: 'Offline 8-language part-of-speech, syntax analysis and natural subtitle clause splitting.',
    },
    diagramIn: { zh: '外语长句原稿', en: 'Long Spoken Passage' },
    diagramOut: { zh: '词性结构与自然断句', en: 'Clean Subtitle Clauses' },
    sampleKind: 'runtime',
    input: {
      zh: '将一段外语口语长句交给本地模型，离线切分出自然的字幕停顿点。',
      en: 'Pass a long spoken passage to a local model to split natural subtitle clauses offline.',
    },
    result: {
      zh: '在不改动原文的前提下标注词性与断句位置，减少字幕断在半句中的情况。',
      en: 'Marks word roles and clause breaks without altering the original text so subtitles split cleanly.',
    },
    facts: [
      { label: { zh: '支持语种', en: 'Languages' }, value: '8 (zh/en/ja/de…)' },
      { label: { zh: '单批处理', en: 'Batch capacity' }, value: '64 docs' },
    ],
    usedApps: [APP_VIDEOLINGO],
  },

  'image.generate': {
    tagline: {
      zh: '根据文字描述生成配图，或基于参考底图调整颜色与局部细节。',
      en: 'Generate images from text prompts, or adjust colors and details from a reference image.',
    },
    diagramIn: { zh: '文字描述 + 参考底图', en: 'Prompt + Reference' },
    diagramOut: { zh: '1024px 生成图像', en: '1024px PNG Output' },
    sampleKind: 'lab',
    input: {
      zh: '先生成一只窗边的蓝色陶瓷杯，再以它为底图，将杯身颜色改为橙色。',
      en: 'Generate a blue mug by a window, then turn only the mug orange using the first image.',
    },
    result: {
      zh: '保留了原有光线、构图与杯把形状，仅将杯身调整为橙色。',
      en: 'Preserved window light, framing and handle shape while changing only the mug color to orange.',
    },
    facts: [
      { label: { zh: '分辨率', en: 'Resolution' }, value: '1024 × 1024' },
      { label: { zh: '格式', en: 'Format' }, value: 'PNG' },
    ],
    usedApps: [APP_PERSONA, APP_OPENMONTAGE],
  },
  'image.upscale': {
    tagline: {
      zh: '在本地显卡上将低分辨率照片或草图放大 2 倍或 4 倍，补全边缘与材质细节。',
      en: 'Upscale low-resolution photos or drafts by 2× or 4× on your local GPU.',
    },
    diagramIn: { zh: '1024px 低清原图', en: '1024px Source Image' },
    diagramOut: { zh: '4096px 高清图像', en: '4096px 4K Output' },
    sampleKind: 'runtime',
    input: {
      zh: '选择一张 1024 像素的原图，在本地执行 4 倍超清放大。',
      en: 'Select a 1024 px image and run 4× super-resolution locally.',
    },
    result: {
      zh: '在保持构图不变的前提下减少边缘锯齿，输出 4096 × 4096 分辨率图像。',
      en: 'Reduced aliasing while keeping the composition intact, outputting a 4096 × 4096 image.',
    },
    facts: [
      { label: { zh: '放大倍率', en: 'Scale' }, value: '2× / 4×' },
      { label: { zh: '最高画质', en: 'Max output' }, value: '4096 × 4096' },
    ],
    usedApps: [APP_PERSONA, APP_OPENMONTAGE],
  },
  'image.face_swap': {
    tagline: {
      zh: '在本地设备上完成人像特征融合，图片处理在你的电脑上运行。',
      en: 'Blend portrait features on your own computer using a local model.',
    },
    diagramIn: { zh: '参考人像 + 目标画面', en: 'Portrait + Scene' },
    diagramOut: { zh: '本机融合输出图像', en: 'Local Blended PNG' },
    sampleKind: 'runtime',
    input: {
      zh: '提供一张人物参考照和一张目标画面，在本地完成面部特征融合。',
      en: 'Select a reference portrait and a target frame for local face blending.',
    },
    result: {
      zh: '按目标画面的光线与角度生成新的 PNG 图像，不修改原始素材。',
      en: 'Matched scene lighting in a new PNG output without modifying the source files.',
    },
    facts: [
      { label: { zh: '运行方式', en: 'Execution' }, value: { zh: '仅本机运行', en: 'Local only' } },
      { label: { zh: '输出格式', en: 'Format' }, value: 'PNG' },
    ],
    usedApps: [APP_PERSONA],
  },
  'vision.locate': {
    tagline: {
      zh: '用自然语言描述目标物体，在画面中返回对应的坐标位置。',
      en: 'Describe an object in plain words and return its coordinates in the image.',
    },
    diagramIn: { zh: '画面 + 「蓝色陶瓷杯」', en: 'Image + Target Phrase' },
    diagramOut: { zh: '目标坐标 (0.50, 0.65)', en: 'Target Coordinates' },
    sampleKind: 'lab',
    input: {
      zh: '在摆满物品的桌面照片中，指定查找“蓝色陶瓷杯”的位置。',
      en: 'Ask the model to locate the blue ceramic mug inside a 512 × 512 photo.',
    },
    result: {
      zh: '准星定位在杯身中心，供桌面交互与应用逻辑直接读取坐标。',
      en: 'Placed the marker on the mug body so apps can read the coordinates directly.',
    },
    facts: [
      { label: { zh: '横向坐标', en: 'X position' }, value: '0.501' },
      { label: { zh: '纵向坐标', en: 'Y position' }, value: '0.655' },
    ],
    usedApps: [APP_ODDBUREAU],
  },
  'video.generate': {
    tagline: {
      zh: '根据文字提示或参考关键帧生成连贯的短视频片段。',
      en: 'Generate short motion video clips from a text prompt or a reference keyframe.',
    },
    diagramIn: { zh: '分镜提示词 / 参考画稿', en: 'Prompt / Keyframe' },
    diagramOut: { zh: '动态 MP4 视频片段', en: 'Motion MP4 Clip' },
    sampleKind: 'lab',
    input: {
      zh: '输入「蓝色水面上轻轻漂浮的红纸船」，或提供一张参考图生成动态镜头。',
      en: 'Prompt “a red paper boat drifting on blue water” from text or a reference frame.',
    },
    result: {
      zh: '生成水波与纸船连贯移动的 MP4 片段，可直接用于分镜与剪辑。',
      en: 'Generated continuous water ripples and boat motion ready for storyboard timelines.',
    },
    facts: [
      { label: { zh: '画面规格', en: 'Frame size' }, value: '512 × 288' },
      { label: { zh: '封装格式', en: 'Format' }, value: 'MP4' },
    ],
    usedApps: [APP_OPENMONTAGE, APP_MONEYPRINTER],
  },
  'video.upscale': {
    tagline: {
      zh: '在本地提升低分辨率视频清晰度，保持帧间稳定与原片音画同步。',
      en: 'Upscale low-resolution clips locally with stable frames and original audio sync.',
    },
    diagramIn: { zh: '低清有声短片 MP4', en: 'Low-Res Clip + Audio' },
    diagramOut: { zh: '4K 音画同步视频', en: '4K Clip (Audio Sync)' },
    sampleKind: 'runtime',
    input: {
      zh: '导入一段带原声的低分辨率短片，在本地显卡上执行跨帧超清增强。',
      en: 'Drop in a low-resolution video clip with audio for local temporal 4× enhancement.',
    },
    result: {
      zh: '提升画面纹理的同时减少帧间闪烁，保留原有帧率与音轨。',
      en: 'Improved frame detail with reduced flicker while keeping all 300 frames and original audio intact.',
    },
    facts: [
      { label: { zh: '时序帧数', en: 'Verified clip' }, value: '300 frames' },
      { label: { zh: '最高输出', en: 'Max scale' }, value: '4K · AAC Sync' },
    ],
    usedApps: [APP_OPENMONTAGE, APP_MONEYPRINTER],
  },
  'video.face_swap': {
    tagline: {
      zh: '支持离线处理视频成片，或驱动 720p 实时画面；关闭实时会话后释放临时帧缓存。',
      en: 'Process full video clips or drive live 720p streams, clearing temporary frames when a session closes.',
    },
    diagramIn: { zh: '角色人像 + 实时视频流', en: 'Portrait + Live Video' },
    diagramOut: { zh: '720p 实时表情重演', en: '720p Live Reenactment' },
    sampleKind: 'runtime',
    input: {
      zh: '选定角色参考人像，在视频成片或低延迟实时画面中同步表情动作。',
      en: 'Bind a character portrait to reenact expressions across an MP4 clip or live 720p stream.',
    },
    result: {
      zh: '表情和口型贴合原片节奏；实时会话关闭后立即释放内存中的临时帧。',
      en: 'Matched expressions and audio timing, clearing live frame buffers when the session ends.',
    },
    facts: [
      { label: { zh: '实时规格', en: 'Live stream' }, value: '1280 × 720 RGB8' },
      { label: { zh: '关闭会话后', en: 'On close' }, value: { zh: '清空帧缓存', en: 'Clears frame buffer' } },
    ],
    usedApps: [APP_OPENMONTAGE],
  },

  'audio.synthesize': {
    tagline: {
      zh: '将文字合成为带停顿和语气变化的自然朗读，适用于伙伴回复、有声书与旁白配音。',
      en: 'Synthesize expressive speech with natural pacing for companions, audiobooks and narration.',
    },
    diagramIn: { zh: '台词文本 + 语气设定', en: 'Script + Tone Prompt' },
    diagramOut: { zh: '24kHz 人声 WAV', en: 'Expressive 24kHz WAV' },
    sampleKind: 'lab',
    input: {
      zh: '选择一种声线风格，以平缓自然的语气朗读诗词或日常台词。',
      en: 'Pick a voice style and read a passage with calm, expressive breathing and cadence.',
    },
    result: {
      zh: '停顿与重音过渡自然，适合对话朗读或视频旁白。',
      en: 'Produced natural pacing and phrasing ready for live playback or narration.',
    },
    facts: [
      { label: { zh: '试听声线', en: 'Sample voices' }, value: { zh: '3 款实录风格', en: '3 Styles' } },
      { label: { zh: '采样率', en: 'Sample rate' }, value: '24 kHz WAV' },
    ],
    usedApps: [APP_ZHIYU, APP_VOICESTUDIO, APP_VIDEOLINGO],
  },
  'audio.transcribe': {
    tagline: {
      zh: '将口语笔记、会议录音或外语视频转写为带时间轴的文字稿。',
      en: 'Turn voice notes, meetings and videos into time-aligned transcripts.',
    },
    diagramIn: { zh: '多语种口语录音 WAV', en: 'Spoken Audio Recording' },
    diagramOut: { zh: '带时间轴文字稿', en: 'Time-Aligned Transcript' },
    sampleKind: 'lab',
    input: {
      zh: '导入一段 10 秒口语语音，无需手动指定语种直接转写。',
      en: 'Drop in a 10-second spoken voice note without manually picking the language.',
    },
    result: {
      zh: '自动识别语种、对齐逐句时间轴并恢复标点、地名与数字。',
      en: 'Detected the language automatically, aligned timestamps and restored punctuation, names and numbers.',
    },
    facts: [
      { label: { zh: '输出精度', en: 'Alignment' }, value: { zh: '逐句时间轴', en: 'Timestamps' } },
      { label: { zh: '支持格式', en: 'Format' }, value: 'WAV / MP3' },
    ],
    usedApps: [APP_OPENWHISPR, APP_VIDEOLINGO, APP_PARENTOS],
  },
  'voice.create': {
    tagline: {
      zh: '用文字描述声线特征，或提供短录音样本，创建可在不同应用间复用的自定义音色。',
      en: 'Describe a voice in words or use a short reference clip to create a reusable custom voice.',
    },
    diagramIn: { zh: '嗓音描述 / 短录音样本', en: 'Voice Prompt / Sample' },
    diagramOut: { zh: '跨应用可复用自定义音色', en: 'Reusable Custom Voice' },
    sampleKind: 'lab',
    input: {
      zh: '提供几秒钟参考录音，或用文字描述声音特征，生成用于朗读新台词的自定义声线。',
      en: 'Provide a short reference clip (or describe a voice style in words) to read new lines in that voice.',
    },
    result: {
      zh: '创建后可保存供伙伴对话、有声故事或视频配音复用。',
      en: 'Saved a consistent custom voice for companions, stories and narration.',
    },
    facts: [
      { label: { zh: '创建方式', en: 'Input modes' }, value: { zh: '录音克隆 / 文本设计', en: 'Audio / Text' } },
      { label: { zh: '采样规格', en: 'Sample rate' }, value: '24 kHz' },
    ],
    usedApps: [APP_VOICESTUDIO, APP_ZHIYU, APP_VIDEOLINGO],
  },
  'audio.speaker.embed': {
    tagline: {
      zh: '在本机从一段语音提取声纹特征，录音无需上传。',
      en: 'Extract speaker features from a short voice clip locally, without uploading the recording.',
    },
    diagramIn: { zh: '单段语音', en: 'Short voice clip' },
    diagramOut: { zh: '声纹向量', en: 'Speaker embedding' },
    sampleKind: 'runtime',
    input: {
      zh: '选择一段清晰的说话录音。',
      en: 'Select a short clip of clear speech.',
    },
    result: {
      zh: 'Runtime 返回声纹向量和所属的声纹空间。应用可以在同一空间内比较向量，并自行管理说话人分组和归档。',
      en: 'Runtime returns an embedding and its vector space. Apps can compare embeddings in the same space and manage speaker grouping and filing.',
    },
    facts: [
      { label: { zh: '运行方式', en: 'Execution' }, value: { zh: '纯本机 ONNX', en: 'Local ONNX' } },
      { label: { zh: '单段输入', en: 'Max clip' }, value: '≤ 30 s' },
    ],
    usedApps: [APP_PARENTOS, APP_OPENWHISPR],
  },
  'audio.separate': {
    tagline: {
      zh: '将混音歌曲或视频音轨分离为独立的人声、鼓点、贝斯与伴奏。',
      en: 'Separate mixed songs or video audio into isolated Vocals, Drums, Bass and Backing stems.',
    },
    diagramIn: { zh: '带配乐的混音歌曲/视频', en: 'Mixed Song / Video' },
    diagramOut: { zh: '人声 · 鼓 · 贝斯 · 伴奏', en: '4 Isolated WAV Stems' },
    sampleKind: 'lab',
    input: {
      zh: '导入一段带背景音乐的混音片段，分离纯人声与伴奏音轨。',
      en: 'Select a mixed recording to split clean vocal and accompaniment stems.',
    },
    result: {
      zh: '配音译制时可保留原片背景音乐仅替换人声，音乐制作时可直接获得分轨素材。',
      en: 'Preserves background music for dubbing or provides isolated stems for arrangement.',
    },
    facts: [
      { label: { zh: '分离轨数', en: 'Stems' }, value: '2 / 4' },
      { label: { zh: '无损格式', en: 'Format' }, value: 'WAV' },
    ],
    usedApps: [APP_VIDEOLINGO, APP_OVERTONE],
  },
  'audio.voice.convert': {
    tagline: {
      zh: '保留原唱的咬字、气息与节奏，将嗓音转换为目标声线并支持升降调。',
      en: 'Preserve the phrasing, breath and timing of a vocal take while converting it to a target voice.',
    },
    diagramIn: { zh: '清唱小样 + 目标声线', en: 'Dry Vocal + Target Voice' },
    diagramOut: { zh: '保留唱腔的转换干声', en: 'Converted Singing Track' },
    sampleKind: 'runtime',
    input: {
      zh: '录一段清唱小样，选定目标声线并按需调整升降半音。',
      en: 'Feed a dry singing vocal take, pick a target voice and set an optional semitone shift.',
    },
    result: {
      zh: '保留原始唱腔和节奏，以目标声线输出新的干声轨道。',
      en: 'Delivered a converted vocal track matched to the original phrasing and timing.',
    },
    facts: [
      { label: { zh: '单曲时长', en: 'Max track' }, value: '600 s' },
      { label: { zh: '音高微调', en: 'Key shift' }, value: '± Semitones' },
    ],
    usedApps: [APP_OVERTONE, APP_VOICESTUDIO],
  },
  'music.generate': {
    tagline: {
      zh: '描述情绪和乐器，生成适合视频或其他创作的原创配乐。',
      en: 'Describe the mood and instruments to generate an original soundtrack for video or other projects.',
    },
    diagramIn: { zh: '配乐描述', en: 'Music prompt' },
    diagramOut: { zh: '立体声原创配乐', en: '44.1kHz Stereo Track' },
    sampleKind: 'lab',
    input: {
      zh: '用一句话描述想要的器乐氛围，直接生成立体声配乐。',
      en: 'Describe the mood and instrumentation for an original stereo music cue.',
    },
    result: {
      zh: '生成 44.1 kHz 立体声原创乐段，可直接用于视频配乐或继续编曲。',
      en: 'Generated a 44.1 kHz stereo track ready for timelines or further arrangement.',
    },
    facts: [
      { label: { zh: '示例输入', en: 'Sample input' }, value: { zh: '文本提示', en: 'Text prompt' } },
      { label: { zh: '音质规格', en: 'Quality' }, value: '44.1 kHz Stereo' },
    ],
    usedApps: [APP_OVERTONE, APP_OPENMONTAGE],
  },
  'music.transcribe': {
    tagline: {
      zh: '将哼唱或乐器演奏录音转为可编辑的 MIDI 音符与和弦谱。',
      en: 'Convert hummed melodies or instrument recordings into editable MIDI notes and chord charts.',
    },
    diagramIn: { zh: '哼唱 / 乐器弹奏录音', en: 'Hummed / Acoustic Clip' },
    diagramOut: { zh: 'MIDI 音符 + ABC 和弦谱', en: 'Editable MIDI & Chords' },
    sampleKind: 'runtime',
    input: {
      zh: '选择一段吉他弹唱或钢琴录音，在本地提取旋律、节拍与和弦。',
      en: 'Select an acoustic or vocal recording to extract notes, chords and beat bars locally.',
    },
    result: {
      zh: '导出可导入编曲软件的 MIDI 音符、ABC 简谱与按小节对齐的和弦轴。',
      en: 'Exported editable MIDI notes, ABC notation and beat-aligned chord progressions.',
    },
    facts: [
      { label: { zh: '导出乐谱', en: 'Exports' }, value: 'MIDI · ABC' },
      { label: { zh: '支持曲长', en: 'Max length' }, value: '10 min' },
    ],
    usedApps: [APP_OVERTONE],
  },

  'realtime.interact': {
    tagline: {
      zh: '支持双向实时语音对话与随时插话打断，同步输出语音和字幕。',
      en: 'Two-way real-time voice conversation with barge-in support and synced captions.',
    },
    diagramIn: { zh: '连续开口 / 随时插话', en: 'Live Speech & Barge-In' },
    diagramOut: { zh: '实时语音回应 + 字幕', en: 'Live Voice + Captions' },
    sampleKind: 'lab',
    input: {
      zh: '开启实时语音通话与伙伴对话，在对方说话时随时插话打断。',
      en: 'Start a live voice call with a companion and interrupt mid-sentence at any time.',
    },
    result: {
      zh: '流式输出语音并同步显示字幕；收到插话时中断当前语音并切换到新回应。',
      en: 'Streams voice with time-aligned captions and cuts off the current reply immediately on barge-in.',
    },
    usedApps: [APP_ZHIYU],
  },
};
