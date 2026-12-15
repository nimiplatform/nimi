import { createHomeDemoContent } from './home-demo-content.js';
import type { LandingLocale } from '../i18n/locale.js';

// Presentation snapshot of the App manifests. These rows describe the demos,
// never an installed package, a published release or a Registry listing.
export const previewGenres = {
  'companions-chat': ['伙伴与对话', 'Companions & chat'],
  'creative-studio': ['创作与设计', 'Creative studio'],
  'research-learning': ['研究与学习', 'Research & learning'],
  'ai-agents': ['智能体', 'AI agents'],
  'audio-music': ['声音与音乐', 'Audio & music'],
  'video-media': ['视频与媒体', 'Video & media'],
  'ai-games': ['互动体验', 'Interactive stories & games'],
  'lifestyle': ['生活', 'Lifestyle'],
  'productivity': ['效率', 'Productivity'],
} as const;

export const previewApps = [
  {
    id: 'nimi.zhiyu', icon: 'zhiyu', genre: 'companions-chat', version: '0.1.0', preview: 'individual',
    zh: ['织羽', '从 Nimi Home 打开织羽，发现角色、了解他们的世界，再把喜欢的角色加为伙伴。下次见面，从同一个对话接着聊。'],
    en: ['Zhiyu', 'Open Zhiyu from Nimi Home to discover characters, visit their worlds and become companions. Come back to the same conversation the next time you meet.'],
    formats: ['pc', 'web', 'mobile'], access: ['agent.local', 'agent.companion', 'agent.acquire', 'agent.configure', 'app.activity'],
    capabilities: [],
  },
  {
    id: 'nimi.utopia', icon: 'utopia', genre: 'companions-chat', version: '0.1.0', preview: 'individual',
    zh: ['NimiUtopia 洞天', '探访伙伴的日常，留一句问候，调整天气与风物，或一起迁入新的洞天。'],
    en: ['NimiUtopia', 'A living scroll where your autonomous Nimi companions spend their days.'],
    formats: ['pc'], access: ['agent.utopia.read', 'agent.utopia.manage', 'agent.local', 'runtime.consume'],
    capabilities: ['text.generate'],
  },
  {
    id: 'nimi.parentos', icon: 'parentos', genre: 'lifestyle', version: '0.1.12', preview: 'individual',
    zh: ['ParentOS 成长底稿', '把日常观察、阶段提醒和一次次测量整理到孩子自己的档案里。桌面端保存在本机，网页端需要连接在线的主电脑。'],
    en: ['ParentOS', 'Bring everyday observations, stage reminders and measurements into each child’s own record. Desktop stores its records locally. The web edition connects to your online primary PC.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'app.activity'],
    capabilities: ['text.generate', 'audio.transcribe'],
  },
  {
    id: 'nimi.harness', icon: 'harness', genre: 'ai-agents', version: '0.3.0', preview: 'workspace',
    zh: ['Nimi Harness', '查看伙伴的任务进度，批准工作区操作，检查并还原改动的文件。'],
    en: ['Nimi Harness', 'Review work from your Nimi partners, approve actions, and restore edited workspace files.'],
    formats: ['pc'], access: ['runtime.consume', 'agent.local', 'agent.session.manage', 'agent.configure', 'agent.body.pc', 'integration.provide', 'integration.consume', 'app.activity'],
    capabilities: ['audio.transcribe'],
  },
  {
    id: 'nimi.stage', icon: 'stage', genre: 'video-media', version: '0.1.7', preview: 'workspace',
    zh: ['Stage', '为角色设计肖像，和舞台上的伙伴对话，制作视频、配音和音效。'],
    en: ['Stage', 'Create a character portrait, talk to a partner on stage, and produce video and audio.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'agent.local'],
    capabilities: ['video.portrait.animate', 'realtime.interact', 'video.transform', 'video.upscale', 'image.generate', 'video.generate', 'audio.synthesize', 'voice.create', 'audio.sound_effect.generate'],
  },
  {
    id: 'nimi.storybook', icon: 'storybook', genre: 'ai-games', version: '0.1.11', preview: 'individual',
    zh: ['Storybook', '从书架挑选故事，通过选择走向不同结局，也可以在创作室编写自己的分支故事。'],
    en: ['Storybook', 'Read and create interactive stories where characters, choices, and narrative move together.'],
    formats: ['pc', 'web'], access: ['runtime.consume'],
    capabilities: ['text.generate'],
  },
  {
    id: 'nimi.avatar', icon: 'avatar', genre: 'companions-chat', version: '0.1.0', preview: 'workspace',
    zh: ['Nimi Avatar', '以 Live2D 或 VRM 桌面形象与伙伴相伴，观看伙伴的动作并听到回应。'],
    en: ['Nimi Avatar', 'Companion Live2D and VRM desktop embodiment for your Nimi partners with synchronized motion and voice.'],
    formats: ['pc'], access: ['realm.data', 'runtime.consume', 'agent.local', 'agent.configure'],
    capabilities: [],
  },
  {
    id: 'nimi.lab', icon: 'lab', genre: 'productivity', version: '0.1.0', preview: 'workspace',
    zh: ['Nimi Lab', '用自己的输入试运行 Nimi 的模型与伙伴能力，查看任务结果与运行记录。'],
    en: ['Nimi Lab', 'Try models and companion capabilities in a developer workspace and inspect each run.'],
    formats: ['pc', 'web'], access: ['realm.data', 'runtime.consume', 'agent.local', 'agent.configure', 'agent.utopia.read', 'app.activity', 'integration.consume'],
    capabilities: [],
  },
  {
    id: 'nimi.inscape', icon: 'inscape', genre: 'lifestyle', version: '0.1.9', preview: 'individual',
    zh: ['Inscape 心相', '从日常笔记和真实困惑开始，借助荣格八维探索自我和人际关系。仅供成年人（18 岁以上）使用。'],
    en: ['Inscape', 'A local-first personality exploration and daily reflection space for adults (18+), applying Jungian cognitive functions to self-understanding and relationships.'],
    formats: ['pc', 'web'], access: ['runtime.consume'],
    capabilities: ['text.generate'],
  },
  {
    id: 'nimi.odd-bureau', icon: 'odd-bureau', genre: 'ai-games', version: '0.1.6', preview: 'individual',
    zh: ['奇物局', '用自带的「早餐之后」或拍一张自己的照片，把桌上的物件变成证人、会发声的器件和有条件要谈的演员。'],
    en: ['Odd Bureau', 'Play with the included breakfast scene or a photo of your own. Everyday objects become witnesses, musical contraptions and actors with demands.'],
    formats: ['pc', 'web'], access: ['runtime.consume'],
    capabilities: ['vision.locate', 'text.generate', 'audio.synthesize'],
  },
  {
    id: 'nimi.overtone', icon: 'overtone', genre: 'audio-music', version: '0.1.10', preview: 'individual',
    zh: ['Nimi Overtone', '在声音坐标上探索曲风，编排歌词和段落，对比不同版本，编辑 ABC 或 MIDI 乐谱。'],
    en: ['Nimi Overtone', 'Explore sounds on a coordinate pad, arrange lyrics, compare takes and edit ABC or MIDI scores.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume'],
    capabilities: ['text.generate', 'music.generate', 'music.transcribe', 'audio.voice.convert', 'audio.separate'],
  },
  {
    id: 'nimi.polyagent', icon: 'polyagent', genre: 'ai-agents', version: '0.1.1', preview: 'individual',
    zh: ['PolyAgent', '选择伙伴，观察预测市场，设置策略约束，用模拟资金核对订单和持仓。'],
    en: ['PolyAgent', 'Choose an agent, review markets and test a strategy with virtual funds in Paper Trading.'],
    formats: ['pc', 'web'], access: ['agent.work', 'integration.consume', 'app.activity'],
    capabilities: [],
  },
  {
    id: 'nimi.realm-persona-studio', icon: 'persona-studio', genre: 'creative-studio', version: '0.1.8', preview: 'individual',
    zh: ['Realm Persona Studio', '创作角色设定，挑选肖像、试听声音，检查草稿再同步到 Realm。'],
    en: ['Realm Persona Studio', 'Create and manage your own Realm Personas—shape character lore, visual candidates, voice auditions, and local drafts before syncing profiles to Realm.'],
    formats: ['pc', 'web', 'mobile'], access: ['realm.data', 'runtime.consume'],
    capabilities: ['text.generate', 'image.generate', 'audio.synthesize'],
  },
  {
    id: 'nimi.realm-world-studio', icon: 'world-studio', genre: 'creative-studio', version: '0.1.8', preview: 'individual',
    zh: ['Realm World Studio', '为世界设计地点、规则和角色，逐条审阅建议，整理自己的世界草稿。'],
    en: ['Realm World Studio', 'Co-create world settings and character concepts with AI, review drafts, and create and organize your own Realm worlds.'],
    formats: ['pc', 'web'], access: ['realm.data', 'runtime.consume', 'app.activity'],
    capabilities: ['text.generate'],
  },
  {
    id: 'nimi.shijing', icon: 'shijing', genre: 'lifestyle', version: '0.1.12', preview: 'individual',
    zh: ['时镜 ShiJing', '排出四柱和紫微命盘，结合节气观察个人节律，按需查看解读。'],
    en: ['ShiJing', 'Deterministic Four Pillars, Ziwei, and 24 Solar Terms chart calculations paired with AI-assisted personal rhythm reflection.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'app.activity'],
    capabilities: ['text.generate'],
  },
  {
    id: 'io.github.nimiplatform.ai-pose-gallery-zh', icon: 'ai-pose-gallery-zh', genre: 'creative-studio', version: '2.0.0', preview: 'creative',
    zh: ['AI 角色参考与合成工作台', '在电脑图库中搭配姿势、服装和人像，查看拼图，再用所选模型生成图像。浏览器可连接同一个工作台。'],
    en: ['Pose & Character Atlas', 'Combine poses, outfits and portraits from your PC library, preview the sheet and generate a character. The browser connects to that same workspace.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['image.generate'],
  },
  {
    id: 'io.github.nimiplatform.airi', icon: 'airi', genre: 'companions-chat', version: '0.15.6-nimi.1', preview: 'creative',
    zh: ['AIRI', '选择喜欢的角色，输入文字或录下语音，边看角色的动作边聊天。下次回来，还能接着上次的话题说下去。'],
    en: ['AIRI', 'Choose a character, type a message or record your voice. Watch your companion respond on stage and return to the conversation later.'],
    formats: ['pc'], access: ['runtime.consume', 'agent.local', 'agent.configure'],
    capabilities: ['text.generate', 'audio.synthesize', 'audio.transcribe'],
  },
  {
    id: 'io.github.nimiplatform.anything-llm', icon: 'anything-llm', genre: 'research-learning', version: '1.20.0', preview: 'knowledge',
    zh: ['AnythingLLM', '在主电脑把文档整理成工作区，从桌面或浏览器针对原文提问，打开回答旁的引用查看相关资料。'],
    en: ['AnythingLLM', 'Organize reference material into workspaces on your PC. Ask a question from the desktop or browser, then open the cited passages behind the answer.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'text.embed', 'text.rerank', 'image.generate', 'audio.transcribe', 'audio.synthesize'],
  },
  {
    id: 'io.github.nimiplatform.bolt-diy', icon: 'bolt-diy', genre: 'creative-studio', version: '1.0.4', preview: 'creative',
    zh: ['bolt.diy', '讨论代码，用构建模式修改项目文件，在工作台中预览结果。'],
    en: ['bolt.diy', 'Discuss code, use Build to edit project files, and preview the result in the workbench.'],
    formats: ['pc', 'web'], access: ['runtime.consume'],
    capabilities: ['text.generate'],
  },
  {
    id: 'io.github.nimiplatform.chatbox', icon: 'chatbox', genre: 'productivity', version: '0.0.1', preview: 'knowledge',
    zh: ['Chatbox', '围绕文档和图片提问，回看对话，或根据描述生成图片。'],
    en: ['Chatbox', 'Chat about documents and images, revisit a conversation, or create an image from a description.'],
    formats: ['pc', 'web'], access: ['runtime.consume'],
    capabilities: ['text.generate', 'image.generate'],
  },
  {
    id: 'io.github.nimiplatform.data-formulator', icon: 'data-formulator', genre: 'research-learning', version: '0.1.0', preview: 'knowledge',
    zh: ['Data Formulator', '导入数据，与 AI 分析助手共同探索。在分析线程中回看图表、核对计算，并从已有结果继续追问。'],
    en: ['Data Formulator', 'Import data, explore it with an AI analyst, and follow the charts and calculations in a branching Data Thread.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate'],
  },
  {
    id: 'ai.nimi.dsh', icon: 'dsh', genre: 'ai-agents', version: '0.2.3', preview: 'knowledge',
    zh: ['Nimi DSH', '在主电脑选择工作区和 Nimi 模型，与助手一起完成任务。在浏览器打开同一会话，继续提问并查看结果。'],
    en: ['Nimi DSH', 'Choose a workspace on your PC, work through a task with a Nimi model, and continue the same conversation from a browser.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'app.activity', 'integration.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'audio.transcribe', 'audio.synthesize'],
  },
  {
    id: 'org.nimiplatform.deeptutor', icon: 'deeptutor', genre: 'research-learning', version: '1.6.22', preview: 'individual',
    zh: ['DeepTutor', '围绕问题和材料提问，查看带出处的解释，再把值得复习的答案整理到电脑上的学习笔记中。'],
    en: ['DeepTutor', 'Ask questions, study readings with citations and keep the explanations worth revisiting in your PC learning workspace.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'text.embed', 'audio.synthesize', 'audio.transcribe', 'image.generate', 'video.generate'],
  },
  {
    id: 'io.github.nimiplatform.deer-flow', icon: 'deer-flow', genre: 'ai-agents', version: '2.3.0-dev', preview: 'knowledge',
    zh: ['DeerFlow', '在主 PC 上按项目整理研究资料，通过会话追问，并直接打开智能体生成的文档。'],
    en: ['DeerFlow', 'Ask questions, organize research in projects and open files prepared by your agent on the primary PC.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.generate', 'image.generate', 'video.generate', 'music.generate', 'audio.synthesize', 'audio.transcribe'],
  },
  {
    id: 'io.github.nimiplatform.dyad', icon: 'dyad', genre: 'creative-studio', version: '1.25.0-beta.1.nimi.5', preview: 'creative',
    zh: ['Dyad', '在本地 Git 工作区中生成、检查代码并实时预览应用。'],
    en: ['Dyad', 'Build, preview, and revise applications in a local Git workspace.'],
    formats: ['pc'], access: ['runtime.consume', 'integration.consume'],
    capabilities: ['text.generate', 'text.embed', 'image.generate', 'audio.transcribe'],
  },
  {
    id: 'io.github.nimiplatform.jev-search', icon: 'jev-search', genre: 'research-learning', version: '0.1.3', preview: 'individual',
    zh: ['Jev Search', '用自然语言跨引擎搜索网页。Jev Search 自动挑选信息源、时间范围与各引擎检索词，并对 Search1API 返回的链接按相关性排序，不生成拼接答案。AI 判定通过 Nimi text.decide 执行，网页检索需配置你自己的 Search1API 密钥。'],
    en: ['Jev Search', 'Search the web in plain language. Jev Search picks sources, time ranges and search terms, then ranks the links Search1API returns, with no generated answers. AI judgments use Nimi text.decide as configured in Nimi, web search needs your own Search1API key.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.decide'],
  },
  {
    id: 'io.github.nimiplatform.jev-ultrafast', icon: 'jev-ultrafast', genre: 'ai-agents', version: '0.1.4', preview: 'individual',
    zh: ['Jev Ultrafast', '给电脑浏览器一个目标，检查模型选中的控件以及每次操作后的页面变化。取得权限后，也可以在网页端接着查看同一任务。'],
    en: ['Jev Ultrafast', 'Give your PC browser a goal, inspect the model’s choice and see how each action changes the page. Review the same task from a permitted Web client.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.decide', 'text.generate'],
  },
  {
    id: 'langcore-live2d-studio', icon: 'langcore-live2d-studio', genre: 'creative-studio', version: '1.0.0', preview: 'workspace',
    zh: ['语核酱 Studio', '独立项目预览。在 Live2D 工作室调整角色的大小、角度和舞台背景。'],
    en: ['LangCore Live2D Studio', 'Independent project preview. Frame a character portrait and change the scene background.'],
    formats: [], access: [],
    capabilities: [],
  },
  {
    id: 'io.github.nimiplatform.mealie', icon: 'mealie', genre: 'lifestyle', version: '3.31.1-nimi.1', preview: 'workspace',
    zh: ['Mealie 家庭食谱本', '把食谱存进主 PC 的厨房，安排每天做什么，再把需要的食材加入购物清单。'],
    en: ['Mealie', 'Keep recipes in your PC kitchen, plan what to cook and take the ingredients to your shopping list.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.generate', 'audio.transcribe'],
  },
  {
    id: 'io.github.nimiplatform.meetily', icon: 'meetily', genre: 'audio-music', version: '0.5.0', preview: 'workspace',
    zh: ['Meetily 会议笔记', '在电脑上录制或导入会议录音，按时间点回听原话，并将讨论整理成可编辑的会议纪要。'],
    en: ['Meetily', 'Record meetings on your PC, revisit the timestamped transcript, and turn discussions into editable meeting notes.'],
    formats: ['pc'], access: ['runtime.consume'],
    capabilities: ['audio.transcribe', 'text.generate'],
  },
  {
    id: 'moneyprinterturbo.studio', icon: 'moneyprinter', genre: 'video-media', version: '0.1.2', preview: 'individual',
    zh: ['MoneyPrinterTurbo', '在电脑或浏览器中编写脚本，搭配图片、视频、配音和定时字幕。让主电脑完成 1080p 渲染，随后预览或保存 MP4 和阶段素材。'],
    en: ['MoneyPrinterTurbo', 'Write in the browser or on your PC, then combine pictures, clips, narration, and timed captions. Your primary PC renders the 1080p video and keeps the MP4 and intermediate files ready to preview or save.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'remote.tunnel', 'integration.provide'],
    capabilities: ['text.generate', 'text.embed', 'audio.synthesize', 'audio.transcribe', 'voice.create', 'image.generate', 'video.generate', 'music.generate'],
  },
  {
    id: 'io.github.nimiplatform.next-ai-draw-io', icon: 'drawio', genre: 'creative-studio', version: '0.4.24', preview: 'individual',
    zh: ['Next AI Draw.io', '把流程描述或文档变成可编辑的流程图，调整单个图形、比较版本并导出。'],
    en: ['Next AI Draw.io', 'Turn a workflow or document into an editable flowchart. Rework individual shapes, compare versions and export the result.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume'],
    capabilities: ['text.generate'],
  },
  {
    id: 'io.github.nimiplatform.nextchat', icon: 'nextchat', genre: 'companions-chat', version: '2.16.1', preview: 'knowledge',
    zh: ['NextChat', '在同一处保存对话、角色面具和绘画记录。让助手朗读回答，进行实时语音对话，或导出聊天记录，稍后继续。'],
    en: ['NextChat', 'Chat with AI, reuse prompt masks, generate images and revisit conversations.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.generate', 'image.generate', 'audio.synthesize', 'realtime.interact'],
  },
  {
    id: 'io.github.nimiplatform.note-gen', icon: 'note-gen', genre: 'research-learning', version: '0.40.1', preview: 'knowledge',
    zh: ['NoteGen', '在 Markdown 工作区收集想法，为写作、知识检索和语音任务选择模型。'],
    en: ['NoteGen', 'Collect ideas in a Markdown workspace and choose models for writing, knowledge search and speech.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.generate', 'text.embed', 'text.rerank', 'audio.transcribe', 'document.ocr', 'audio.synthesize'],
  },
  {
    id: 'io.github.nimiplatform.open-design', icon: 'open-design', genre: 'creative-studio', version: '0.27.3-nimi.4', preview: 'creative',
    zh: ['OpenDesign', '用对话确认设计方向，在同一个项目里修改文件、预览效果并导出作品。'],
    en: ['OpenDesign', 'Create interactive prototypes, slide decks and media, then refine and export them from the same project.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'image.generate', 'video.generate', 'audio.synthesize', 'audio.sound_effect.generate', 'music.generate'],
  },
  {
    id: 'io.github.nimiplatform.open-notebook', icon: 'open-notebook', genre: 'research-learning', version: '1.15.3-nimi.1', preview: 'individual',
    zh: ['Open Notebook', '注重隐私的个人研究工作区：将论文、图表与笔记整理进本地笔记本，通过带引用的问答与跨资料检索核对依据，并将选定资料合成为多发言人播客。'],
    en: ['Open Notebook', 'Privacy-first research workspace for organizing documents, web pages, and notes, asking grounded questions with clickable citations, and turning sources into multi-speaker podcasts via Nimi AI.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'text.embed', 'audio.transcribe', 'audio.synthesize'],
  },
  {
    id: 'io.github.nimiplatform.open-pencil', icon: 'open-pencil', genre: 'creative-studio', version: '0.18.0-beta.1.nimi.1', preview: 'creative',
    zh: ['OpenPencil', '打开设计文件，调整组件与文字排版，再将选中的图层导出为图片或代码。'],
    en: ['OpenPencil', 'Open a design file, adjust components and typography, then export selected layers as artwork or code.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.generate'],
  },
  {
    id: 'io.github.nimiplatform.opencut', icon: 'opencut', genre: 'video-media', version: '0.1.0', preview: 'creative',
    zh: ['OpenCut', '在同一条时间线上剪辑视频与音频，并将语音转为可编辑字幕。'],
    en: ['OpenCut', 'Edit video and audio on a multitrack timeline and turn speech into editable captions.'],
    formats: ['pc', 'web'], access: ['runtime.consume'],
    capabilities: ['audio.transcribe'],
  },
  {
    id: 'openmontage.studio', icon: 'openmontage', genre: 'video-media', version: '0.1.4', preview: 'individual',
    zh: ['OpenMontage', '先改剧本、审阅每个分镜和配图，试听旁白后再交给主电脑合成 720p 视频。'],
    en: ['OpenMontage', 'Produce narrated videos from source footage and generated media, with transcription, subtitles and local rendering powered by Nimi.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'image.generate', 'audio.synthesize', 'audio.transcribe', 'video.generate', 'music.generate'],
  },
  {
    id: 'ai.nimi.openwhispr', icon: 'openwhispr', genre: 'audio-music', version: '1.12.0', preview: 'individual',
    zh: ['OpenWhispr', '由 Nimi AI 驱动的桌面语音听写、多说话人会议笔记、音频转写与基于笔记的 AI 对话应用。'],
    en: ['OpenWhispr', 'Desktop voice dictation, multi-speaker meeting notes, audio transcription, and note-grounded AI chat powered by Nimi AI.'],
    formats: ['pc'], access: ['runtime.consume'],
    capabilities: ['audio.transcribe', 'text.generate', 'text.embed', 'audio.speaker.embed'],
  },
  {
    id: 'io.github.nimiplatform.paperless-ai', icon: 'paperless-ai', genre: 'research-learning', version: '4.8.3-nimi.1', preview: 'knowledge',
    zh: ['Paperless-AI 文档档案库', '整理扫描件和电子文档，审阅分类建议，打开回答所引用的原件。'],
    en: ['Paperless-AI', 'Organize scanned and digital documents, review suggested metadata and find the source for an answer.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.generate', 'text.embed', 'document.ocr'],
  },
  {
    id: 'io.github.nimiplatform.pdfmathtranslate', icon: 'pdfmathtranslate', genre: 'research-learning', version: '1.9.12', preview: 'workspace',
    zh: ['PDFMathTranslate 论文翻译', '在电脑上翻译整篇科研论文或指定页码，保存单语译文，或用双语 PDF 逐页对照原文。'],
    en: ['PDFMathTranslate', 'Translate selected pages or an entire scientific paper on your PC. Save the translated PDF or compare each original page with its translation in a bilingual edition.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.generate', 'document.layout', 'document.ocr'],
  },
  {
    id: 'io.github.nimiplatform.presenton', icon: 'presenton', genre: 'creative-studio', version: '0.9.12-beta.2', preview: 'individual',
    zh: ['Presenton', '输入主题或导入文档，逐页修改文字与版式，从电脑工作区导出 PowerPoint 或 PDF。'],
    en: ['Presenton', 'Create slides from a short brief or a document, refine their text and layouts, and export PowerPoint or PDF from your PC workspace.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'image.generate', 'text.embed'],
  },
  {
    id: 'io.github.nimiplatform.prompt-optimizer', icon: 'prompt-optimizer', genre: 'creative-studio', version: '2.18.0', preview: 'knowledge',
    zh: ['Prompt Optimizer 提示词优化器', '把想法写成提示词，比较不同版本和模型的回答。在图像和视频工作区生成作品，把值得复用的提示词存入收藏。'],
    en: ['Prompt Optimizer', 'Draft prompts, compare versions and models, and generate images or video. Keep the prompts worth reusing in Favorites.'],
    formats: ['pc', 'web'], access: ['runtime.consume'],
    capabilities: ['text.generate', 'image.generate', 'video.generate'],
  },
  {
    id: 'io.github.nimiplatform.reactive-resume', icon: 'reactive-resume', genre: 'creative-studio', version: '6.1.2', preview: 'workspace',
    zh: ['Reactive Resume', '在页面编辑器里整理经历和求职材料，使用选定的 Nimi 模型，根据简历已有内容起草修改建议。'],
    en: ['Reactive Resume', 'Build a resume in the page editor, organize application materials and ask your chosen Nimi model to suggest edits grounded in your experience.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.consume', 'integration.provide'],
    capabilities: ['text.generate', 'audio.transcribe', 'audio.synthesize'],
  },
  {
    id: 'io.github.nimiplatform.readest', icon: 'readest', genre: 'research-learning', version: '0.12.26', preview: 'workspace',
    zh: ['Readest 阅读器', '将电子书导入个人书库，自选字号与版式阅读，把高亮和笔记留在对应的段落旁。'],
    en: ['Readest', 'Bring your ebooks into a personal library. Read at your own pace, collect passages and follow your notes back to the page.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.generate', 'text.embed', 'audio.synthesize'],
  },
  {
    id: 'io.github.nimiplatform.resume-matcher', icon: 'resume-matcher', genre: 'creative-studio', version: '1.4.0', preview: 'workspace',
    zh: ['Resume Matcher 简历匹配', '导入个人经历，对照职位描述审核修改，排版导出 PDF，并在看板中跟踪投递进度。'],
    en: ['Resume Matcher', 'Import your experience, review edits against a job description, prepare a PDF and keep track of the jobs you applied for.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate'],
  },
  {
    id: 'io.github.nimiplatform.screenshot-to-code', icon: 'screenshot-to-code', genre: 'creative-studio', version: '0.1.1', preview: 'creative',
    zh: ['Screenshot to Code 截图转代码', '从参考图生成页面，查看 HTML 源码，再点选预览里的具体元素，告诉模型你想改哪里。'],
    en: ['Screenshot to Code', 'Start with a visual reference. Compare the generated page against it, point to a detail you want changed and inspect the HTML.'],
    formats: ['pc', 'web'], access: ['runtime.consume'],
    capabilities: ['text.generate', 'image.generate', 'vision.locate'],
  },
  {
    id: 'io.github.nimiplatform.shinsekai', icon: 'shinsekai', genre: 'creative-studio', version: '2.7.0', preview: 'creative',
    zh: ['Shinsekai', '在自己的小说库里浏览章节、识别角色，或者在桌面上创作有多种结局的互动剧本。'],
    en: ['Shinsekai', 'Browse chapters and identify characters from your own novel library. Create and edit interactive scripts with multiple endings on the desktop.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate'],
  },
  {
    id: 'org.nimiplatform.sillytavern', icon: 'sillytavern', genre: 'companions-chat', version: '1.19.9-nimi.2', preview: 'individual',
    zh: ['SillyTavern', '为角色设定来历、语气与开场白，使用 Nimi 模型与他们交谈。你可以修改回复、续写场景，或回到电脑上的角色库接着聊。'],
    en: ['SillyTavern', 'Build character cards and give each story a setting. Chat with your Nimi models, shape the next reply, and keep the conversation in your PC library.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'text.embed', 'image.generate', 'audio.synthesize', 'audio.transcribe', 'text.decide'],
  },
  {
    id: 'io.github.nimiplatform.toonflow-app', icon: 'toonflow-app', genre: 'video-media', version: '2.0.2', preview: 'creative',
    zh: ['Toonflow', '在分镜画布上写镜头、提取手势参考，把材质纹理制成法线图。画布与素材保存在项目文件夹里。'],
    en: ['Toonflow', 'Write shots, extract hand pose references and turn textures into normal maps on a single storyboard canvas.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'image.generate', 'video.generate', 'audio.synthesize', 'vision.hand_landmarks', 'image.normal_map'],
  },
  {
    id: 'nimiplatform.vane', icon: 'vane', genre: 'research-learning', version: '0.1.11', preview: 'individual',
    zh: ['Vane', '上传文档、提出问题，并用引文核对回答。连接 PC 上的搜索服务后，还可以结合外部网页开展研究。'],
    en: ['Vane', 'Ask questions about your files and inspect the passages behind each answer. Add your PC search service to include external sources.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'integration.provide', 'integration.consume'],
    capabilities: ['text.generate', 'text.embed'],
  },
  {
    id: 'ai.nimi.videolingo', icon: 'videolingo', genre: 'video-media', version: '0.2.0', preview: 'individual',
    zh: ['VideoLingo', '导入视频或录音，核对带时间对齐的原文，翻译并校对双语字幕。在浏览器继续处理自己电脑上的同一个项目。'],
    en: ['VideoLingo', 'Import a video or recording, check its time-aligned transcript, and proofread bilingual subtitles. Open the same PC project from your browser.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['audio.transcribe', 'text.generate', 'text.annotate', 'audio.separate', 'audio.synthesize', 'voice.create'],
  },
  {
    id: 'nimiplatform.voicestudio', icon: 'voicestudio', genre: 'audio-music', version: '0.5.9', preview: 'individual',
    zh: ['VoiceStudio', '在电脑上创建声线、转写录音、编排有声书或为视频配音。浏览器连接这台电脑后，也能使用同一个声音工作区。'],
    en: ['VoiceStudio', 'Work with voices, transcribe recordings, narrate chapters and dub video in a PC audio workspace. A connected browser can work with that same PC.'],
    formats: ['pc', 'web', 'mobile'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['audio.synthesize', 'audio.transcribe', 'voice.create', 'text.generate', 'audio.separate'],
  },
  {
    id: 'io.github.nimiplatform.weknora', icon: 'weknora', genre: 'research-learning', version: '0.9.1', preview: 'knowledge',
    zh: ['WeKnora', '将文档整理成个人知识库，针对选定的资料提问，随时核对答案引用的原始段落。'],
    en: ['WeKnora', 'Bring your documents into a personal knowledge base and get answers you can check against the original passages.'],
    formats: ['pc', 'web'], access: ['runtime.consume', 'remote.tunnel'],
    capabilities: ['text.generate', 'text.embed', 'text.rerank', 'audio.transcribe'],
  },
] as const;

export type PreviewApp = (typeof previewApps)[number];

const additionalCapabilities: Record<string, [string, string]> = {
  'video.portrait.animate': ['肖像表演', 'Portrait performance'],
  'video.transform': ['视频变换', 'Video transformation'],
  'audio.sound_effect.generate': ['音效生成', 'Sound effects'],
  'text.rerank': ['结果重排', 'Reranking'],
  'document.ocr': ['文字识别', 'Text recognition'],
  'document.layout': ['文档版面分析', 'Document layout'],
  'vision.hand_landmarks': ['手部关键点', 'Hand landmarks'],
  'image.normal_map': ['法线贴图', 'Normal maps'],
};

// Only slots which allow cloud use belong in the cloud service picker.
const localCapabilities: Readonly<Record<string, string>> = {
  'nimi.inscape': 'text.generate',
  'io.github.nimiplatform.meetily': 'audio.transcribe',
  'io.github.nimiplatform.note-gen': 'document.ocr',
};

export function isLocalOnly(appId: string, capability: string) {
  return localCapabilities[appId] === capability;
}

export function localizedPreviewApps(locale: LandingLocale) {
  const labels = new Map(createHomeDemoContent(locale).capabilities.map(({ id, label }) => [id, label]));
  const index = locale === 'zh' ? 0 : 1;
  for (const [key, names] of Object.entries(additionalCapabilities)) labels.set(key, names[index]);
  return previewApps.map(({ id, icon, genre, version, formats, capabilities, access, zh, en }) => {
    const [name, task] = locale === 'zh' ? zh : en;
    const ai = capabilities.map(key => ({ key, label: labels.get(key)!, localOnly: isLocalOnly(id, key) }));
    return {
      id, name, task, version, genre, formats, capabilities: ai, access,
      iconSrc: icon === 'avatar' ? '/logo.svg' : '/demo/' + icon + '-icon.png',
      tags: [previewGenres[genre][index]],
      searchText: [zh[0], en[0], id, task, ...previewGenres[genre], ...capabilities, ...ai.map(c => c.label)].join(' ').toLowerCase(),
    };
  });
}
