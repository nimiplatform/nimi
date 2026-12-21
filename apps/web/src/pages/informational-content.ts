export type InformationalLocale = 'en' | 'zh';

export type CatalogApp = {
  id: string;
  name: string;
  license: string;
  repository: string;
  capabilities: ReadonlyArray<string>;
  platforms: ReadonlyArray<'macOS arm64' | 'Windows x86_64'>;
  summary?: { en: string; zh: string };
};

const WINDOWS_ONLY = ['Windows x86_64'] as const;
const MACOS_AND_WINDOWS = ['macOS arm64', 'Windows x86_64'] as const;

/**
 * Limited static projection of the admitted public catalog
 * (nimi-app-registry index + descriptors at d5e9d95, reviewed 2026-11-14).
 * Web presents display fields only; it owns no admission, install,
 * availability, or update truth.
 */
export const APP_CATALOG: ReadonlyArray<CatalogApp> = [
  {
    id: 'nimi.parentos',
    name: 'ParentOS',
    platforms: MACOS_AND_WINDOWS,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/nimiapp-parentos',
    capabilities: ['text.generate', 'audio.transcribe'],
    summary: {
      zh: '记录孩子的成长与家庭观察，整理成长档案和阶段提醒。',
      en: `Keep a child's growth journal and family observations, organized into records and stage reminders.`,
    },
  },
  {
    id: 'nimi.overtone',
    name: 'Nimi Overtone',
    platforms: MACOS_AND_WINDOWS,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/nimiapp-overtone',
    capabilities: ['text.generate', 'music.generate', 'music.transcribe', 'audio.voice.convert', 'audio.separate'],
    summary: {
      zh: '整理音乐创作项目、歌词与音频候选，比较和管理创作版本。',
      en: 'Organize music projects, lyrics, and audio takes, and compare creative versions.',
    },
  },
  {
    id: 'nimi.storybook',
    name: 'Storybook',
    platforms: MACOS_AND_WINDOWS,
    license: 'Apache-2.0',
    repository: 'https://github.com/nimiplatform/nimiapp-storybook',
    capabilities: ['text.generate'],
    summary: {
      zh: '阅读和创作互动故事，让角色、选择与叙事共同推进故事体验。',
      en: 'Read and create interactive stories where characters, choices, and narrative move together.',
    },
  },
  {
    id: 'nimi.realm-persona-studio',
    name: 'Realm Persona Studio',
    platforms: MACOS_AND_WINDOWS,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/nimiapp-realm-persona-studio',
    capabilities: ['text.generate', 'image.generate', 'audio.synthesize'],
    summary: {
      zh: '创建和管理自己的 Realm Persona，维护角色资料与创作草稿。',
      en: 'Create and manage your own Realm Personas, keeping profiles and drafts in one place.',
    },
  },
  {
    id: 'nimi.shijing',
    name: '时镜 ShiJing',
    platforms: MACOS_AND_WINDOWS,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/nimiapp-shijing',
    capabilities: ['text.generate'],
    summary: {
      zh: '结合四柱与节气等确定性排盘，提供个人节律观察与解读。',
      en: 'A personal rhythm companion built on deterministic traditional calendar charting, with readings to reflect on.',
    },
  },
  {
    id: 'nimi.inscape',
    name: 'Inscape 心相',
    platforms: MACOS_AND_WINDOWS,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/nimiapp-inscape',
    capabilities: ['text.generate'],
    summary: {
      zh: '面向成年人的本地性格探索与日常反思工具，用认知功能视角理解自己和关系。',
      en: 'A local tool for adults exploring personality and everyday reflection through a cognitive-function lens.',
    },
  },
  {
    id: 'nimi.realm-world-studio',
    name: 'Realm World Studio',
    platforms: MACOS_AND_WINDOWS,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/nimiapp-realm-world-studio',
    capabilities: ['text.generate'],
    summary: {
      zh: '与 AI 共创世界设定与角色构想，审阅草稿，创建并整理自己的 Realm 世界。',
      en: 'Co-create world settings and character ideas with AI, review drafts, and organize your own Realm worlds.',
    },
  },
  {
    id: 'nimiplatform.vane',
    name: 'Vane',
    platforms: MACOS_AND_WINDOWS,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/Vane',
    capabilities: ['text.generate', 'text.embed'],
    summary: {
      zh: '用 Nimi 托管的 AI 搜索、研究与阅读文档。',
      en: 'Search, research, and read documents with Nimi-managed AI.',
    },
  },
  {
    id: 'openmontage.studio',
    name: 'OpenMontage',
    platforms: MACOS_AND_WINDOWS,
    license: 'AGPL-3.0-only',
    repository: 'https://github.com/nimiplatform/OpenMontage',
    capabilities: [
      'text.generate',
      'image.generate',
      'video.generate',
      'audio.synthesize',
      'audio.transcribe',
      'music.generate',
    ],
    summary: {
      zh: '从素材与生成媒体制作带旁白的视频，转写、字幕与本地渲染由 Nimi 提供。',
      en: 'Produce narrated videos from source footage and generated media, with transcription, subtitles, and local rendering powered by Nimi.',
    },
  },
  {
    id: 'io.github.nimiplatform.next-ai-draw-io',
    name: 'Next AI Draw.io',
    platforms: MACOS_AND_WINDOWS,
    license: 'Apache-2.0',
    repository: 'https://github.com/nimiplatform/next-ai-draw-io',
    capabilities: ['text.generate'],
    summary: {
      zh: '用自然语言、图像和文档创建与编辑 draw.io 图表，并可恢复历史或导出成果。',
      en: 'Create and edit draw.io diagrams with natural language, images, and documents, then restore history or export your work.',
    },
  },
  {
    id: 'org.nimiplatform.sillytavern',
    name: 'SillyTavern',
    platforms: MACOS_AND_WINDOWS,
    license: 'AGPL-3.0',
    repository: 'https://github.com/nimiplatform/SillyTavern',
    capabilities: ['text.generate', 'text.embed', 'image.generate', 'audio.synthesize', 'audio.transcribe', 'text.decide'],
  },
  {
    id: 'org.nimiplatform.deeptutor',
    name: 'DeepTutor',
    platforms: MACOS_AND_WINDOWS,
    license: 'Apache-2.0',
    repository: 'https://github.com/nimiplatform/DeepTutor',
    capabilities: ['text.generate', 'text.embed', 'audio.synthesize', 'audio.transcribe', 'image.generate', 'video.generate'],
  },
  {
    id: 'io.github.nimiplatform.open-notebook',
    name: 'Open Notebook',
    platforms: MACOS_AND_WINDOWS,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/open-notebook',
    capabilities: ['text.generate', 'text.embed', 'audio.transcribe', 'audio.synthesize'],
  },
  {
    id: 'io.github.nimiplatform.presenton',
    name: 'Presenton',
    platforms: MACOS_AND_WINDOWS,
    license: 'Apache-2.0',
    repository: 'https://github.com/nimiplatform/presenton',
    capabilities: ['text.generate', 'image.generate', 'text.embed'],
  },
  {
    id: 'nimi.odd-bureau',
    name: '奇物局',
    platforms: MACOS_AND_WINDOWS,
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/nimiapp-odd-bureau',
    capabilities: ['text.generate', 'vision.locate', 'image.generate', 'video.generate', 'music.generate', 'audio.synthesize', 'audio.transcribe', 'voice.create'],
  },
  {
    id: 'nimi.polyagent',
    name: 'PolyAgent',
    platforms: MACOS_AND_WINDOWS,
    license: 'Apache-2.0',
    repository: 'https://github.com/nimiplatform/nimiapp-polyagent',
    capabilities: [],
  },
  {
    id: 'moneyprinterturbo.studio',
    name: 'MoneyPrinterTurbo',
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/MoneyPrinterTurbo',
    capabilities: ['text.generate', 'text.embed', 'audio.synthesize', 'audio.transcribe', 'image.generate', 'video.generate', 'voice.create', 'music.generate'],
    platforms: WINDOWS_ONLY,
  },
  {
    id: 'ai.nimi.openwhispr',
    name: 'OpenWhispr',
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/openwhispr',
    capabilities: ['audio.transcribe', 'text.generate', 'text.embed', 'audio.speaker.embed'],
    platforms: WINDOWS_ONLY,
  },
  {
    id: 'nimiplatform.voicestudio',
    name: 'VoiceStudio',
    license: 'AGPL-3.0-only',
    repository: 'https://github.com/nimiplatform/VoiceStudio',
    capabilities: ['audio.synthesize', 'audio.transcribe', 'voice.create', 'text.generate', 'audio.separate'],
    platforms: WINDOWS_ONLY,
  },
  {
    id: 'io.github.nimiplatform.jev-search',
    name: 'Jev Search',
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/jev-search',
    capabilities: ['text.decide'],
    platforms: WINDOWS_ONLY,
  },
  {
    id: 'io.github.nimiplatform.jev-ultrafast',
    name: 'Jev Ultrafast',
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/jev-ultrafast',
    capabilities: ['text.decide', 'text.generate'],
    platforms: WINDOWS_ONLY,
  },
  {
    id: 'ai.nimi.videolingo',
    name: 'VideoLingo',
    license: 'Apache-2.0',
    repository: 'https://github.com/nimiplatform/VideoLingo',
    capabilities: ['audio.transcribe', 'audio.separate', 'text.generate', 'text.annotate', 'audio.synthesize', 'voice.create'],
    platforms: WINDOWS_ONLY,
  },
];

export const CAPABILITY_LABELS: Record<InformationalLocale, Readonly<Record<string, string>>> = {
  zh: {
    'text.generate': '图文理解与写作',
    'text.embed': '记忆语义检索',
    'text.decide': '多选权衡决策',
    'text.annotate': '多语种断句',
    'text.rerank': '文档重排序',
    'image.generate': '图像生成',
    'image.normal_map': '材质法线图',
    'image.upscale': '4× 图像超清',
    'image.face_swap': '人像融合',
    'video.generate': '视频生成',
    'video.upscale': '视频超清',
    'video.face_swap': '实时视频换脸',
    'vision.hand_landmarks': '手部关键点',
    'vision.locate': '画面目标定位',
    'realtime.interact': '毫秒级语音对话',
    'audio.sound_effect.generate': '音效生成',
    'audio.synthesize': '自然朗读',
    'audio.transcribe': '语音转写',
    'voice.create': '音色克隆',
    'audio.speaker.embed': '声纹提取',
    'audio.separate': '人声伴奏分离',
    'audio.voice.convert': '歌声转换',
    'music.generate': '配乐创作',
    'music.transcribe': '录音自动扒谱',
  },
  en: {
    'text.generate': 'Multimodal text',
    'text.embed': 'Semantic search',
    'text.decide': 'Smart decisions',
    'text.annotate': 'Syntax & clauses',
    'text.rerank': 'Document reranking',
    'image.generate': 'Image studio',
    'image.normal_map': 'Material normal map',
    'image.upscale': '4× image upscale',
    'image.face_swap': 'Portrait swap',
    'video.generate': 'Video studio',
    'video.upscale': '4× video upscale',
    'video.face_swap': 'Live video swap',
    'vision.hand_landmarks': 'Hand landmarks',
    'vision.locate': 'Visual pointing',
    'realtime.interact': 'Live voice chat',
    'audio.sound_effect.generate': 'Sound effects',
    'audio.synthesize': 'Natural speech',
    'audio.transcribe': 'Transcription',
    'voice.create': 'Voice cloning',
    'audio.speaker.embed': 'Speaker embeddings',
    'audio.separate': 'Stem splitter',
    'audio.voice.convert': 'Singing swap',
    'music.generate': 'Music studio',
    'music.transcribe': 'Audio to MIDI',
  },
};

export type InformationalContent = {
  home: {
    metaTitle: string;
    title: string;
    intro: string;
    worldsTitle: string;
    worldsBody: string;
    worldsExampleTitle: string;
    worldsExampleSteps: ReadonlyArray<string>;
    startTitle: string;
    startBody: string;
    downloadCta: string;
    appsCta: string;
  };
};

export const INFORMATIONAL_CONTENT: Record<InformationalLocale, InformationalContent> = {
  zh: {
    home: {
      metaTitle: '在 Nimi Home 认识伙伴与世界',
      title: '在电脑上认识一位 AI 伙伴',
      intro:
        '从一段声音、一个故事开始。在 Home 认识伙伴，直接接着聊，或选择获准的聊天应用继续对话。',
      worldsTitle: '把喜欢的角色带到电脑上',
      worldsBody:
        '看看角色来自怎样的世界，再决定想邀请谁。',
      worldsExampleTitle: '怎么开始相处',
      worldsExampleSteps: [
        '浏览角色故事，试听声音，挑一位喜欢的角色。',
        '在 Home 中添加伙伴，选择一个可用的对话模型。',
        '长期记忆保存在电脑上。使用云端模型时，必要的对话内容和相关记忆可能发给服务商。',
      ],
      startTitle: '安装 Nimi',
      startBody:
        '安装 Nimi，在浏览器登录账号并选择本地数据目录。开始对话前，准备本地模型或连接云服务。',
      downloadCta: '查看下载与支持平台',
      appsCta: '逛逛全部应用',
    },
  },
  en: {
    home: {
      metaTitle: 'Meet companions in Nimi Home',
      title: 'Meet an AI companion on your computer',
      intro:
        'Listen to a voice sample, explore a story and meet a companion in Home. Continue chatting in Home or choose an authorized companion chat app.',
      worldsTitle: 'Bring a character home',
      worldsBody:
        'Explore a character’s world before deciding who to invite.',
      worldsExampleTitle: 'How it works',
      worldsExampleSteps: [
        'Browse the stories and listen to character voices.',
        'Add a companion in Home and choose an available model for chat.',
        'Long-term memory stays on your PC. A cloud model may receive relevant chat and memory excerpts.',
      ],
      startTitle: 'Install Nimi',
      startBody:
        'Install Nimi, sign in through your browser and choose a local data folder. Prepare a local model or connect a cloud service before chatting.',
      downloadCta: 'Check downloads & platforms',
      appsCta: 'Browse all apps',
    },
  },
};
