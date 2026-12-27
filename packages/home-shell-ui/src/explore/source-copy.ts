export function sourceCopy(locale: 'en' | 'zh') {
  const zh = locale === 'zh';
  return {
    greetingTab: zh ? "初遇招呼" : "First words",
    dialogueYou: zh ? "你" : "You",
    dialogueTitle: zh ? "相处片段" : "Sample exchanges",
    firstMeetingTitle: zh ? "初次相遇" : "First meeting",
    drivesTitle: zh ? "动机与追求" : "What matters to them",
    knowledgeTitle: zh ? "擅长与学识" : "Expertise & knowledge",
    boundariesTitle: zh ? "相处边界" : "Boundaries",
    constraintsTitle: zh ? "认知与权限限制" : "Knowledge & access limits",
    dialogueNumber: (ordinal: number) => zh ? `片段 ${ordinal}` : `Exchange ${ordinal}`,
    voicePlay: zh ? "播放语音" : "Play voice",
    voicePause: zh ? "暂停语音" : "Pause voice",
    voicePreview: zh ? "声音试听" : "Voice preview",
    voicePreviewDuration: (seconds: number) => zh ? `${seconds} 秒` : `${seconds}s`,
    voicePlaybackError: zh ? "语音试听加载失败" : "Couldn't play voice preview",
    profileDetailsTitle: zh ? "形象与设定" : "Appearance & profile",
    profileIdentityField: zh ? "年岁与形态" : "Age & form",
    profileSpeciesField: zh ? "族群与特征" : "Species & traits",
    appearanceVoiceTitle: zh ? "外貌与声音" : "Appearance and voice",
    readMore: zh ? "阅读全文" : "Read more",
    readLess: zh ? "收起全文" : "Show less",
    galleryTitle: zh ? "人物形象" : "Character gallery",
    galleryCount: (count: number) => zh ? `${count} 张设定图` : `${count} visuals`,
    galleryOpenImage: (label: string) => zh ? `查看大图：${label}` : `Inspect full image: ${label}`,
    galleryClose: zh ? "关闭预览" : "Close preview",
    galleryPrev: zh ? "上一张" : "Previous image",
    galleryNext: zh ? "下一张" : "Next image",
    galleryScrollPrev: zh ? "向左查看更多设定图" : "Scroll left to view earlier visuals",
    galleryScrollNext: zh ? "向右查看更多设定图" : "Scroll right to view more visuals",
    galleryRole: zh ? {"portrait":"全身定妆","scene_moment":"故事瞬影","full_body_turnaround":"标准三视图","face_neutral":"正脸参考","avatar":"头像","referenceImage":"参考图"} : {"portrait":"Full portrait","scene_moment":"Story moment","full_body_turnaround":"Turnaround sheet","face_neutral":"Neutral face","avatar":"Avatar","referenceImage":"Reference"},
  };
}

// Only Persona Studio's published style codes are translated. Free text keeps its authored spelling.
const styleLabels: Record<string, { zh: string; en: string }> = {
  CARING: { zh: "关怀型", en: "Caring" },
  PLAYFUL: { zh: "顽皮型", en: "Playful" },
  INTELLECTUAL: { zh: "理智型", en: "Intellectual" },
  CONFIDENT: { zh: "自信型", en: "Confident" },
  MYSTERIOUS: { zh: "神秘型", en: "Mysterious" },
  ROMANTIC: { zh: "浪漫型", en: "Romantic" },
  HUMOROUS: { zh: "幽默", en: "Humorous" },
  SARCASTIC: { zh: "讽刺", en: "Sarcastic" },
  GENTLE: { zh: "温和", en: "Gentle" },
  DIRECT: { zh: "直率", en: "Direct" },
  OPTIMISTIC: { zh: "乐观", en: "Optimistic" },
  REALISTIC: { zh: "务实", en: "Realistic" },
  DRAMATIC: { zh: "戏剧化", en: "Dramatic" },
  PASSIONATE: { zh: "热情", en: "Passionate" },
  REBELLIOUS: { zh: "叛逆", en: "Rebellious" },
  INNOCENT: { zh: "天真", en: "Innocent" },
  WISE: { zh: "睿智", en: "Wise" },
  ECCENTRIC: { zh: "古怪", en: "Eccentric" },
  CONVERSATION: { zh: "对话", en: "Conversation" },
};

export function sourceStyleLabel(value: string, locale: 'zh' | 'en') {
  const label = value.trim();
  return styleLabels[label.toUpperCase()]?.[locale] ?? label;
}
