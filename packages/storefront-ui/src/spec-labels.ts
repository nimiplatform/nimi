const CAPABILITY_LABELS: Readonly<Record<'zh' | 'en', Readonly<Record<string, string>>>> = {
  zh: {
    'text.generate': '图文理解与写作',
    'text.embed': '记忆语义检索',
    'text.decide': '多选权衡决策',
    'text.annotate': '多语种断句',
    'image.generate': '图像生成',
    'image.upscale': '4× 图像超清',
    'image.face_swap': '人像融合',
    'video.generate': '视频生成',
    'video.upscale': '视频超清',
    'video.face_swap': '实时视频换脸',
    'vision.locate': '画面目标定位',
    'realtime.interact': '毫秒级语音对话',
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
    'image.generate': 'Image generation',
    'image.upscale': '4× image upscale',
    'image.face_swap': 'Portrait swap',
    'video.generate': 'Video generation',
    'video.upscale': 'Video upscale',
    'video.face_swap': 'Live video swap',
    'vision.locate': 'Visual pointing',
    'realtime.interact': 'Live voice chat',
    'audio.synthesize': 'Natural speech',
    'audio.transcribe': 'Transcription',
    'voice.create': 'Voice cloning',
    'audio.speaker.embed': 'Speaker embeddings',
    'audio.separate': 'Stem separation',
    'audio.voice.convert': 'Singing conversion',
    'music.generate': 'Music generation',
    'music.transcribe': 'Audio to MIDI',
  },
};

const APP_ACCESS_LABELS: Readonly<Record<'zh' | 'en', Readonly<Record<string, string>>>> = {
  zh: {
    'realm.data': 'Realm 数据',
    'runtime.consume': 'AI 运行时',
    'agent.local': '本地 Agent',
    'agent.session.manage': '管理伙伴会话与定时任务',
    'agent.companion': '伙伴陪伴会话',
    'agent.acquire': '发现角色和建立伙伴',
    'agent.configure': 'Agent 配置',
    'agent.utopia.read': '读取洞天与伙伴近况',
    'agent.utopia.manage': '管理伙伴洞天',
    'app.activity': '应用动态与提醒',
    'agent.work': '伙伴工作与交付',
    'agent.body.pc': '电脑操作能力',
    'agent.body.app': '应用内操作能力',
    'agent.trigger.delegate': '触发器与提醒委托',
    'integration.consume': '集成服务',
    'integration.provide': '提供集成工具与服务',
    'integration.manage': '管理集成服务',
  },
  en: {
    'realm.data': 'Realm data',
    'runtime.consume': 'AI runtime',
    'agent.local': 'Local agents',
    'agent.session.manage': 'Manage partner sessions & schedules',
    'agent.companion': 'Companion conversations',
    'agent.acquire': 'Discover characters and add partners',
    'agent.configure': 'Agent configuration',
    'agent.utopia.read': 'Read partner habitat state',
    'agent.utopia.manage': 'Manage partner habitats',
    'app.activity': 'App activity & reminders',
    'agent.work': 'Partner work & deliverables',
    'agent.body.pc': 'Computer control actions',
    'agent.body.app': 'App-scoped actions',
    'agent.trigger.delegate': 'Scheduled & delegated triggers',
    'integration.consume': 'Integration services',
    'integration.provide': 'Provide integration tools',
    'integration.manage': 'Manage integrations',
  },
};

export function formatCapabilityLabel(id: string, zh: boolean): string {
  const label = CAPABILITY_LABELS[zh ? 'zh' : 'en'][id];
  return label ? `${label} (${id})` : id;
}

export function formatAccessLabel(id: string, zh: boolean): string {
  const label = APP_ACCESS_LABELS[zh ? 'zh' : 'en'][id];
  return label ? `${label} (${id})` : id;
}
