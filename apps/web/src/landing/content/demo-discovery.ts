import type { PreviewApp } from './preview-apps.js';

type AppId = PreviewApp['id'];
type Labels = readonly [zh: string, en: string];

// Short tasks for browsing. Keep the full descriptions for the detail view.
export const discoveryTasks: Record<AppId, Labels> = {
  'nimi.zhiyu': ['遇见新伙伴，延续每一次对话', 'Meet a companion and pick up your conversation'],
  'nimi.utopia': ['拜访伙伴居住的小岛', 'Visit your companions on their island'],
  'nimi.parentos': ['记录成长中的日常与变化', 'Keep a record of your child’s growth'],
  'nimi.harness': ['让伙伴处理任务，逐项确认改动', 'Delegate tasks and review each change'],
  'nimi.stage': ['为角色设计肖像、表演和配音', 'Create a portrait, performance and voice'],
  'nimi.storybook': ['在分支故事中选择自己的结局', 'Choose your own ending in a branching story'],
  'ai.nimi.desktop-avatar': ['让伙伴以动态形象陪在桌面', 'Bring an animated companion to your desktop'],
  'nimi.lab': ['试一试模型能做什么', 'Try out a model and inspect the results'],
  'nimi.inscape': ['从日记里读懂自己 · 18+', '18+ · Reflect on your journal entries'],
  'nimi.odd-bureau': ['让照片里的物件成为案件证人', 'Question the objects in a photo to solve a case'],
  'nimi.overtone': ['探索声音，比较不同版本', 'Explore sounds and compare takes'],
  'nimi.polyagent': ['用模拟资金检验策略', 'Test a strategy with virtual funds'],
  'nimi.realm-persona-studio': ['从性格到声线，塑造一个角色', 'Shape a character’s personality and voice'],
  'nimi.realm-world-studio': ['为世界设计地点、人物和规则', 'Build a world with places, people and rules'],
  'nimi.shijing': ['结合节气，观察个人节律', 'Explore personal rhythms through the solar terms'],
  'io.github.nimiplatform.ai-pose-gallery-zh': ['组合姿势、服装与人像', 'Combine poses, outfits and portraits'],
  'io.github.nimiplatform.airi': ['和屏幕前的角色交流', 'Chat with a character on screen'],
  'io.github.nimiplatform.anything-llm': ['向文档提问，回到原文核对', 'Ask about a document and check the source'],
  'io.github.nimiplatform.bolt-diy': ['从想法到能预览的应用', 'Turn an idea into an app you can preview'],
  'io.github.nimiplatform.chatbox': ['用文字、图片和文档提问', 'Ask questions with text, images and files'],
  'io.github.nimiplatform.data-formulator': ['从表格出发，探索数据关系', 'Explore patterns in your data'],
  'ai.nimi.dsh': ['在不同设备上接着处理任务', 'Continue a task on another device'],
  'org.nimiplatform.deeptutor': ['带着问题阅读，保存学习笔记', 'Ask questions as you read and save notes'],
  'io.github.nimiplatform.deer-flow': ['从研究问题到可读的报告', 'Turn a research question into a report'],
  'io.github.nimiplatform.dyad': ['预览每一次代码修改', 'Preview each code change'],
  'io.github.nimiplatform.jev-search': ['用自然语言跨站搜索', 'Search across sites in your own words'],
  'io.github.nimiplatform.jev-ultrafast': ['观察浏览器如何完成任务', 'Watch a browser complete a task'],
  'langcore-live2d-studio': ['调整 Live2D 角色与舞台', 'Frame a Live2D character on stage'],
  'io.github.nimiplatform.mealie': ['把一周的食谱变成购物清单', 'Turn a weekly meal plan into a shopping list'],
  'io.github.nimiplatform.meetily': ['从会议纪要定位到发言原文', 'Trace a meeting note back to the transcript'],
  'moneyprinterturbo.studio': ['把脚本和素材编排成视频', 'Assemble a video from a script and clips'],
  'io.github.nimiplatform.next-ai-draw-io': ['将文字变成可编辑的流程图', 'Turn text into an editable flowchart'],
  'io.github.nimiplatform.nextchat': ['给不同对话选择角色面具', 'Choose a persona for each chat'],
  'io.github.nimiplatform.note-gen': ['整理想法，建立写作空间', 'Organize your ideas in a writing space'],
  'io.github.nimiplatform.open-design': ['在对话中推敲设计方案', 'Refine a design through conversation'],
  'io.github.nimiplatform.open-notebook': ['整合多份资料，追溯每条引用', 'Bring sources together and follow citations'],
  'io.github.nimiplatform.open-pencil': ['编辑设计文件，导出图层', 'Edit a design and export layers'],
  'io.github.nimiplatform.opencut': ['剪辑视频，校对时间轴上的字幕', 'Edit clips and check captions on a timeline'],
  'openmontage.studio': ['从剧本到分镜，逐镜审阅', 'Review a storyboard shot by shot'],
  'ai.nimi.openwhispr': ['把口述内容整理成笔记', 'Turn dictation into notes'],
  'io.github.nimiplatform.paperless-ai': ['整理扫描件并查找原文', 'Organize scans and find the original text'],
  'io.github.nimiplatform.pdfmathtranslate': ['对照原文与译文阅读论文', 'Read a paper alongside its translation'],
  'io.github.nimiplatform.presenton': ['从提纲生成可编辑的演示文稿', 'Turn an outline into editable slides'],
  'io.github.nimiplatform.prompt-optimizer': ['比较不同提示词的结果', 'Compare results from different prompts'],
  'io.github.nimiplatform.reactive-resume': ['从个人经历开始编写简历', 'Build a résumé from your experience'],
  'io.github.nimiplatform.readest': ['在原文旁保留高亮和笔记', 'Keep highlights and notes beside the text'],
  'io.github.nimiplatform.resume-matcher': ['对照职位要求修改简历', 'Tailor your résumé to a job description'],
  'io.github.nimiplatform.screenshot-to-code': ['把参考图转换为网页', 'Turn a reference image into a web page'],
  'io.github.nimiplatform.shinsekai': ['从小说角色开始写分支剧本', 'Write a branching script with novel characters'],
  'org.nimiplatform.sillytavern': ['挑选角色，续写一段对话', 'Pick a character and continue the dialogue'],
  'io.github.nimiplatform.toonflow-app': ['把姿势与纹理放进分镜画布', 'Work with poses and textures on a storyboard'],
  'nimiplatform.vane': ['对照引用检查文档问答', 'Check answers against cited passages'],
  'ai.nimi.videolingo': ['按时间轴校对双语字幕', 'Review bilingual subtitles on a timeline'],
  'nimiplatform.voicestudio': ['为有声书或视频设计声音', 'Design a voice for an audiobook or video'],
  'io.github.nimiplatform.weknora': ['整理文档，建立个人知识库', 'Build a personal knowledge base from files'],
};

export const discoveryFeatures = [
  {
    id: 'nimi.zhiyu', accent: '#176659', action: ['认识伙伴', 'Meet a companion'],
    description: ['从不同世界的角色中，找到想深入了解的那一个。成为伙伴后，下次见面可以接着聊。',
      'Meet characters from different worlds. Choose a companion and pick up the conversation next time.'],
  },
  {
    id: 'nimi.storybook', accent: '#8e4343', action: ['试读第一幕', 'Read the first scene'],
    description: ['一张湿透的车票，一趟开往昨天的末班车。试读《末班车没有终点》，让你的选择决定下一幕。',
      'A soaked ticket. A train bound for yesterday. Start “The last train has no terminus” and choose what happens next.'],
  },
  {
    id: 'nimi.odd-bureau', accent: '#95591f', action: ['调查早餐桌', 'Investigate the case'],
    description: ['早餐桌上少了一瓣橘子。向杯子、时钟和书本收集证词，找出谁在说谎。',
      'A slice of orange is missing from the breakfast table. Question the cup, the clock and the book to find out who’s lying.'],
  },
  {
    id: 'io.github.nimiplatform.meetily', accent: '#356345', action: ['查看会议', 'Review the meeting'],
    description: ['谁答应周五带来展架？顺着会议纪要回到发言原文，再整理出下一步要做的事。',
      'Who promised to bring the stand on Friday? Check the transcript against the meeting notes and write down the next steps.'],
  },
  {
    id: 'io.github.nimiplatform.next-ai-draw-io', accent: '#116e77', action: ['编辑流程图', 'Edit the flowchart'],
    description: ['描述一个过程，得到一张可编辑的流程图。调整节点，比较前后版本。',
      'Describe a process to get an editable flowchart. Adjust the steps and compare the two versions.'],
  },
] satisfies { id: AppId; accent: string; action: Labels; description: Labels }[];

export const discoveryShelves = [
  {
    id: 'stories', title: ['故事与世界', 'Stories & worlds'],
    apps: ['nimi.utopia', 'nimi.storybook', 'nimi.odd-bureau', 'nimi.realm-world-studio', 'nimi.zhiyu',
      'nimi.realm-persona-studio', 'io.github.nimiplatform.airi', 'io.github.nimiplatform.shinsekai'],
  },
  {
    id: 'creative', title: ['创作与表达', 'Creativity & expression'],
    apps: ['nimi.stage', 'io.github.nimiplatform.open-design', 'nimi.overtone', 'io.github.nimiplatform.next-ai-draw-io',
      'openmontage.studio', 'io.github.nimiplatform.opencut', 'io.github.nimiplatform.open-pencil',
      'nimiplatform.voicestudio', 'io.github.nimiplatform.toonflow-app', 'ai.nimi.videolingo'],
  },
  {
    id: 'research', title: ['学习与研究', 'Learning & research'],
    apps: ['io.github.nimiplatform.open-notebook', 'org.nimiplatform.deeptutor', 'io.github.nimiplatform.data-formulator',
      'io.github.nimiplatform.readest', 'io.github.nimiplatform.anything-llm', 'io.github.nimiplatform.pdfmathtranslate',
      'io.github.nimiplatform.weknora', 'nimiplatform.vane'],
  },
  {
    id: 'work', title: ['工作与协作', 'Work & collaboration'],
    apps: ['io.github.nimiplatform.meetily', 'nimi.harness', 'io.github.nimiplatform.note-gen',
      'io.github.nimiplatform.presenton', 'ai.nimi.openwhispr', 'io.github.nimiplatform.deer-flow',
      'io.github.nimiplatform.paperless-ai', 'ai.nimi.dsh'],
  },
] satisfies { id: string; title: Labels; apps: AppId[] }[];
