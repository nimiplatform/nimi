type OnboardingVoiceCompanion = {
  readonly id: string;
  readonly name: string;
  readonly world: string;
  readonly role: string;
  readonly avatarSrc: string;
  readonly portraitSrc: string;
  readonly isCutout: boolean;
  readonly backdropSrc: string;
  readonly voiceUrl: string;
  readonly duration: string;
  readonly quote: string;
};

type OnboardingFeaturedApp = {
  readonly id: string;
  readonly name: string;
  readonly categoryTag: string;
  readonly summary: string;
  readonly iconSrc: string;
  readonly previewImageSrc: string;
};

// Published curated character excerpts and voice recordings shared with the public
// /home showcase (provenance: public/demo/explore/SOURCES.json). Never personal data.
export const ONBOARDING_VOICE_COMPANIONS: Readonly<
  Record<'zh' | 'en', ReadonlyArray<OnboardingVoiceCompanion>>
> = {
  zh: [
    {
      id: 'heguan',
      name: '禾罐',
      world: '瓷炭院',
      role: '青绿釉陶偶 · 砖画创作者',
      avatarSrc: '/demo/explore/emberware-court-character-0.png',
      portraitSrc: '/story/heguan-cutout-v2.webp',
      isCutout: true,
      backdropSrc: '/demo/explore/emberware-court-cover.png',
      voiceUrl: '/demo/explore/heguan-voice.mp3',
      duration: '0:14',
      quote: '“急不得。等这道斜阳移到第三格窗棂，阴影最深的时候，我才好拿矿彩点出檐下的烟痕。”',
    },
    {
      id: 'luomi',
      name: '罗弥',
      world: '行脉诸洲',
      role: '澄汊河城线路修复师',
      avatarSrc: '/demo/explore/meridian-archipelago-character-1.png',
      portraitSrc: '/demo/explore/meridian-archipelago-character-1.png',
      isCutout: false,
      backdropSrc: '/demo/explore/meridian-archipelago-cover.webp',
      voiceUrl: '/demo/explore/luomi-voice.mp3',
      duration: '0:07',
      quote: '“等他们排上号，街坊早喝西北风去了。拿上铜锥和引信，两个时辰内准给它重新续上！”',
    },
    {
      id: 'liuwenxing',
      name: '柳问荇',
      world: '行脉诸洲',
      role: '石渠退修前辈 · 水岸看守人',
      avatarSrc: '/demo/explore/meridian-archipelago-character-0.png',
      portraitSrc: '/demo/explore/meridian-archipelago-character-0.png',
      isCutout: false,
      backdropSrc: '/demo/explore/meridian-archipelago-cover.webp',
      voiceUrl: '/demo/explore/liuwenxing-voice.mp3',
      duration: '0:10',
      quote: '“地脉不是井水，你这头多抽一口，下游三道闸口就得断流。慢下来，按规矩查验。”',
    },
    {
      id: 'peiyu',
      name: '佩榆阿姨',
      world: '瓷炭院',
      role: '老院住户 · 刊物撰稿人',
      avatarSrc: '/demo/explore/emberware-court-character-1.png',
      portraitSrc: '/demo/explore/emberware-court-character-1.png',
      isCutout: false,
      backdropSrc: '/demo/explore/emberware-court-cover.png',
      voiceUrl: '/demo/explore/peiyu-voice.mp3',
      duration: '0:18',
      quote: '“禾罐一早就在廊檐下对光看砖，小炉火上还坐着温水呢。过日子就是这慢火候。”',
    },
  ],
  en: [
    {
      id: 'heguan',
      name: 'Heguan',
      world: 'Emberware Court',
      role: 'Glazed clay folk · Brick artist',
      avatarSrc: '/demo/explore/emberware-court-character-0.png',
      portraitSrc: '/story/heguan-cutout-v2.webp',
      isCutout: true,
      backdropSrc: '/demo/explore/emberware-court-cover.png',
      voiceUrl: '/demo/explore/heguan-voice.mp3',
      duration: '0:14',
      quote: '"Can\'t rush it. When the sunlight reaches the third lattice pane, I can dab in the soot under the eaves."',
    },
    {
      id: 'luomi',
      name: 'Luo Mi',
      world: 'Meridian Archipelago',
      role: 'Clearfork line repairer',
      avatarSrc: '/demo/explore/meridian-archipelago-character-1.png',
      portraitSrc: '/demo/explore/meridian-archipelago-character-1.png',
      isCutout: false,
      backdropSrc: '/demo/explore/meridian-archipelago-cover.webp',
      voiceUrl: '/demo/explore/luomi-voice.mp3',
      duration: '0:07',
      quote: '"Grab the copper awl and the fuse—we\'ll have the line working again within four hours!"',
    },
    {
      id: 'liuwenxing',
      name: 'Liu Wenxing',
      world: 'Meridian Archipelago',
      role: 'Retired canal negotiator',
      avatarSrc: '/demo/explore/meridian-archipelago-character-0.png',
      portraitSrc: '/demo/explore/meridian-archipelago-character-0.png',
      isCutout: false,
      backdropSrc: '/demo/explore/meridian-archipelago-cover.webp',
      voiceUrl: '/demo/explore/liuwenxing-voice.mp3',
      duration: '0:10',
      quote: '"The earth\'s currents aren\'t well water—draw extra here and three locks downstream run dry. Take it steady."',
    },
    {
      id: 'peiyu',
      name: 'Auntie Peiyu',
      world: 'Emberware Court',
      role: 'Courtyard neighbor & columnist',
      avatarSrc: '/demo/explore/emberware-court-character-1.png',
      portraitSrc: '/demo/explore/emberware-court-character-1.png',
      isCutout: false,
      backdropSrc: '/demo/explore/emberware-court-cover.png',
      voiceUrl: '/demo/explore/peiyu-voice.mp3',
      duration: '0:18',
      quote: '"Heguan\'s been studying a brick under the eaves since morning, with warm water on the stove. Life goes over a low flame."',
    },
  ],
};

// Editorial cards link to the directory, which owns current availability.
export const ONBOARDING_FEATURED_APPS: Readonly<
  Record<'zh' | 'en', ReadonlyArray<OnboardingFeaturedApp>>
> = {
  zh: [
    {
      id: 'nimi.utopia',
      name: 'NimiUtopia 洞天',
      categoryTag: '栖居画卷',
      summary: '推门看望住在 2.5D 手绘海岛与竹院里的伙伴，拨动潮汐天气、递张门前便签。',
      iconSrc: '/demo/utopia-icon.png',
      previewImageSrc: '/story/app-previews/zh/nimi.utopia.webp',
    },
    {
      id: 'nimi.odd-bureau',
      name: '奇物局',
      categoryTag: '奇趣探索',
      summary: '拍下桌上的杯子或旧书，让身边寻常物件活成一座可以互动的奇趣微世界。',
      iconSrc: '/demo/odd-bureau-icon.png',
      previewImageSrc: '/story/app-previews/zh/nimi.odd-bureau.webp',
    },
    {
      id: 'nimi.storybook',
      name: 'Storybook',
      categoryTag: '互动故事',
      summary: '走进雾港与异域故事宇宙，在对话与分支选择里亲手写下下一页。',
      iconSrc: '/demo/storybook-icon.png',
      previewImageSrc: '/story/app-previews/zh/nimi.storybook.webp',
    },
    {
      id: 'openmontage.studio',
      name: 'OpenMontage',
      categoryTag: '开源视频台',
      summary: '从脚本、分镜画面到旁白配音一站编排，直接共用你配好的本机 AI。',
      iconSrc: '/demo/openmontage-icon.png',
      previewImageSrc: '/story/app-previews/zh/openmontage.studio.webp',
    },
  ],
  en: [
    {
      id: 'nimi.utopia',
      name: 'NimiUtopia',
      categoryTag: 'Habitat Scroll',
      summary: 'Visit companions on 2.5D islands, tune weather, and leave notes.',
      iconSrc: '/demo/utopia-icon.png',
      previewImageSrc: '/story/app-previews/en/nimi.utopia.webp',
    },
    {
      id: 'nimi.odd-bureau',
      name: 'Odd Bureau',
      categoryTag: 'Playful Worlds',
      summary: 'Snap an everyday object on your desk and turn it into a tiny world.',
      iconSrc: '/demo/odd-bureau-icon.png',
      previewImageSrc: '/story/app-previews/en/nimi.odd-bureau.webp',
    },
    {
      id: 'nimi.storybook',
      name: 'Storybook',
      categoryTag: 'Interactive Fiction',
      summary: 'Step into living story worlds and shape every twist through dialogue.',
      iconSrc: '/demo/storybook-icon.png',
      previewImageSrc: '/story/app-previews/en/nimi.storybook.webp',
    },
    {
      id: 'openmontage.studio',
      name: 'OpenMontage',
      categoryTag: 'Open-Source Video',
      summary: 'Turn scripts, storyboards, and narration into cuts on your local AI.',
      iconSrc: '/demo/openmontage-icon.png',
      previewImageSrc: '/story/app-previews/en/openmontage.studio.webp',
    },
  ],
};
