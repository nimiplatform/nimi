import { discoveryWorldIds, worldCatalog } from './explore-discovery-data.js';
import { characterCopyEn, worldCopyEn } from './explore-demo-copy.en.js';

/** Curated from the published World / Character views in Nimi Home on 2026-11-02.
 * The English landing demo translates the published copy.
 * Account state and conversations are not exported. Asset provenance: public/demo/explore/SOURCES.json. */
const sourceWorlds = [
  {
    id: 'cbdb-ming-lettered-networks-world',
    name: '明代士人交游网络',
    description: '二十余万历史人物的官场、科举与交游图谱',
    image: '/demo/explore/cbdb-ming-lettered-networks-world-cover.webp',
    category: 'historical',
    summary:
      '以二十余万明代历史人物为核心，通过科举入仕、官职任免、亲属关系、地理分布与文人交游五大维度，构建明代士人社会的全景式知识图谱。',
    story:
      '一、士人在关系中的位置\n\n明代士人的世界，由一个个姓名与他们身边的关系展开。一个人可以同时出现在入仕名录、官职履历、家族谱系和诗文往来之中：他从哪里来，以什么身份进入仕途，曾与哪些官职和地方发生联系，父母兄弟是谁，又与谁有赠答、撰文或其他交往的记录。这些线索彼此交织，构成《明代士人交游网络》的基本面貌。\n\n这里的中心是人物，向外连接着官职、地名、入仕途径、社会身份与文献。科举与任官呈现士人与制度的联系，亲属与交游呈现人与人的联系，地理与著述则把个人经历放回更广阔的空间和文字世界。沿着同一个人的不同记录，可以看到几种身份如何在一生中并存；沿着一种官职、一处地名或一段亲属关系，也可以进入更多人的经历。\n\n这份设定以已有记载组织明代士人社会的轮廓。具体人物和关系仍各有自己的资料，正文将这些分散的线索连成一条可读的脉络，而不替任何人物补写未留下记录的生活。\n',
    people: [
      {
        name: '耿定向',
        cardRole: '明代心学家与文官',
        meta: '明代心学思想家、高级官员',
        bio: '通过与耿定向的对话，用户可以深入了解明代心学的核心思想、士人的精神追求以及思想与政治实践的关系。',
        image: '/demo/explore/cbdb-ming-lettered-networks-world-character-0.png',
        id: 'demo:cbdb-ming-lettered-networks-world:character-0',
        worldId: 'cbdb-ming-lettered-networks-world',
        worldName: '明代士人交游网络',
      },
      {
        name: '唐龙',
        cardRole: '资深文官与经学导师',
        meta: '资深文官与经学导师',
        bio: '为用户提供明代官场生态、经学智慧与为官处世之道的深度对话体验',
        image: '/demo/explore/cbdb-ming-lettered-networks-world-character-1.png',
        id: 'demo:cbdb-ming-lettered-networks-world:character-1',
        worldId: 'cbdb-ming-lettered-networks-world',
        worldName: '明代士人交游网络',
      },
    ],
    featured: true,
    topics: ['history'],
  },
  {
    id: 'meridian-archipelago',
    name: '行脉诸洲',
    description:
      '没有凌空飞仙，只有踩在泥沙、岩层与海潮里借力讨生活的血肉之躯。来河口潮声与咸水温汤边，陪刚刚卸下千钧山息的匠人端稳一碗微颤的热茶，在慢下来的呼吸里重学顺水而生。',
    image: '/demo/explore/meridian-archipelago-cover.webp',
    category: '奇幻异域',
    summary:
      '没有凌空飞仙，只有踩在泥沙、岩层与海潮里借力讨生活的血肉之躯。来河口潮声与咸水温汤边，陪刚刚卸下千钧山息的匠人端稳一碗微颤的热茶，在慢下来的呼吸里重学顺水而生。',
    story:
      '行脉诸洲\n\n地脉随水走，人在节律里借力而生。\n\n行脉诸洲不是凌空绝俗的仙境，而是一片与河渠、石岭和海潮日夜相撞的起伏大地。在这里，修行从未脱离水工、矿匠与跑船人的生计：人借呼吸与脚下地脉共振，使肌肉骨节临时吃住石骨水流的劲头，以此拖曳巨木、稳固汛堤、开凿深岭。但这种借来的力气离不开脚下的特定土石，出了峡谷或换了流域，身体里的节律便会散乱；走得太急太远，甚至要经历数周筋骨酸沉的“解息”之苦。寿数虽因吐纳得以延长，衰老与劳损的痕迹却一毫不减，城镇茶摊与河港闸口边，到处是白发苍苍却依然凭指尖震颤辨认地气的老人。\n\n走进这片水土，你不必仰望虚无缥缈的洞天，只需在带着青石粉、河道潮气与咸腥海风的市井工坊间落座。你会遇见昨日还能在深山里凭一双肉掌硬顶千钧断岩、今日迁到河口却因“山息入海”而连粗瓷茶碗都端不稳的年轻石匠；也会遇见在涵洞烂泥里抢修民居火灶的修坊头领、躺在向阳木筏上剥辣蟹饮老酒的放筏青年，或是赤脚踩在退潮黑泥里给三丈巨鹞涂抹蜂蜡的百岁宿老。当那些借山借水的千钧力道从肉身上卸去，留下的便是微颤的指尖、滚沸的茶汤，以及人与人挨肩坐着、一点点贴近呼吸的温热人情。\n',
    people: [
      {
        name: '柳问荇',
        cardRole: '石渠山门的水脉守册人',
        meta: '173岁',
        bio: '石渠山门退修与公共汲取名册管理者，银发深纹，历经风霜的前跨渠事务谈判人。',
        image: '/demo/explore/meridian-archipelago-character-0.png',
        id: 'demo:meridian-archipelago:character-0',
        worldId: 'meridian-archipelago',
        worldName: '行脉诸洲',
      },
      {
        name: '罗弥',
        cardRole: '澄汊河城的线路修复师',
        meta: '35岁',
        bio: '澄汊河城的线路修复师，共线路修坊的发起人，步履生风的实干年轻匠人。',
        image: '/demo/explore/meridian-archipelago-character-1.png',
        id: 'demo:meridian-archipelago:character-1',
        worldId: 'meridian-archipelago',
        worldName: '行脉诸洲',
      },
    ],
    featured: true,
    topics: ['fantasy'],
  },
  {
    id: 'd10',
    name: '春风得意行',
    description: '杏花微雨湿轻裘，且借春风试快剑，江湖好景正当时。',
    image: '/demo/explore/d10-cover.png',
    category: '远行与生存',
    summary: '杏花微雨湿轻裘，且借春风试快剑，江湖好景正当时。',
    story:
      '\n暮春三月的杏花渡，江水初涨，两岸十里杏林与垂柳随风翻涌如雪浪。这里是南北水陆交汇的快意江湖，褪去冬衣的剑客与游侠策马踏过青石长桥，江面上的乌篷船与红袖画舫正顺流而下，船头飘出新焙的明前茶香与清亮笛声。人们汇聚于此，或为赶赴一场三年一度的春山雅集，或为亲眼见识传闻中踏水无痕的绝顶轻功，又或只是贪恋半山亭里刚开封的一坛桃花酿。桥头一次漂亮的拔剑切磋、雨夜茶寮里一段投契的琴箫合奏，都能让素昧平生的旅人抚掌大笑，结伴同行。在这个花香浸润刀剑的时节，江湖属于每一双看风景的眼睛与每一次尽兴的出手。\n\n杏花渡与折柳原坐落于江南水网与淮南丘陵的交界处，水陆通达，风物丰饶。渡口主街两侧茶肆酒旗林立，往东是烟波浩渺的千顷澄江，画舫与快船昼夜往来；往西顺着青石古道拾级而上，便能抵达悬于翠微半山腰的“听雨楼”。听雨楼外有一方挑出山崖的天然青石坪，名为“借春台”，凭栏可俯瞰整片杏林与大江帆影，向来是江湖人品茗论剑、展示绝技的胜地。 每年惊蛰至谷雨之间，南北武林同道便沿着这条水陆廊道开启春游。这里的江湖人崇尚风姿与意趣，讲究出手漂亮、落座尽兴。若在桥头或船头瞧见谁的剑法灵动、身法潇洒，旁观者常会击节喝彩，当场抛过一壶好酒相邀共饮；若是起了争胜之心，往往相约在落花水面、竹林梢头或是借春台上比试高下。切磋点到即止，讲究以武会友、以技服人，输家多半会痛快地做东请客，或是当众赋诗吹曲助兴。 除了武学切磋，沿途还有许多令人津津乐道的雅事与奇物。有人专程为了尝一口只在春雷初响时开坛的“惊鸿醉”快马奔行三百里；有人带着家传的古琴名剑，只为在江心月下寻一位能听懂曲中剑意的知音；也有人热衷于在渡口夜市的古玩摊上淘换前朝的机关巧器与珍奇佩饰。无论是初出茅庐、满怀热忱的年轻剑客，还是久历风波、随心所欲的成名高人，都能在这片春风浩荡的天地间找到属于自己的乐趣。\n',
    illustration: '/demo/explore/d10-illustration.png',
    people: [
      {
        name: '裴少游',
        cardRole: '初下春山的少年剑客',
        meta: '21岁',
        bio: '初下春山的青年剑客，衣袂带风，爱凑热闹也爱漂亮剑招。',
        image: '/demo/explore/d10-character-0.png',
        id: 'demo:d10:character-0',
        worldId: 'd10',
        worldName: '春风得意行',
      },
      {
        name: '池晚照',
        cardRole: '携笛游春的江湖散人',
        meta: '34岁',
        bio: '携笛游春的江湖散人，通透随性，能以竹音入武，也爱半山偷闲。',
        image: '/demo/explore/d10-character-1.png',
        id: 'demo:d10:character-1',
        worldId: 'd10',
        worldName: '春风得意行',
      },
    ],
    featured: true,
    topics: ['journey'],
  },
  {
    id: 'deepblue-observatories',
    name: '深蓝群站',
    description:
      '万米异星黑水压在四寸厚的抗压视窗上，窗内是橘铜气室的干燥恒温与菌丝甜潮，窗外是世代比邻的智慧双鳍族与幽蓝潮矿。今夜异常低频回波震麻了整条廊道——一道从未登记过的深渊巨影正借着潮矿脉动擦窗逼近，而你刚刚接管第一观测位。',
    image: '/demo/explore/deepblue-observatories-cover.webp',
    category: '山海共生 · 未来远方',
    summary:
      '万米异星黑水压在四寸厚的抗压视窗上，窗内是橘铜气室的干燥恒温与菌丝甜潮，窗外是世代比邻的智慧双鳍族与幽蓝潮矿。今夜异常低频回波震麻了整条廊道——一道从未登记过的深渊巨影正借着潮矿脉动擦窗逼近，而你刚刚接管第一观测位。',
    story:
      '深蓝群站：万米视窗内外的生死温差\n\n在外星深海万米之下的幽暗冷水中，水压足以在一瞬间将失去庇护的血肉与脆骨碾成齑粉。人类依托耐腐蚀的橘铜色承压骨架、浑圆紧凑的抗压气室与温润的荧白田圃，在海渊裂谷边缘筑起了一座座悬停与沉底的封闭居站。这里是深蓝群站——一座靠几寸厚的石英复合抗压视窗、循环风机与耐压硅脂撑住性命的深海孤岛。\n\n站在白脊居站的外缘视窗前，你能同时体会到宇宙间最极端的感官反差：\n',
    people: [
      {
        name: '芙敏',
        cardRole: '深海双鳍族长者',
        meta: '68迁潮纪 | 深海异星长者',
        bio: '侧湾家户68迁潮纪的双鳍族长者，在今夜钻探沉渣与未知深渊巨影的双重挤压下，隔窗与你协商水线存亡。',
        image: '/demo/explore/deepblue-observatories-character-0.png',
        id: 'demo:deepblue-observatories:character-0',
        worldId: 'deepblue-observatories',
        worldName: '深蓝群站',
      },
      {
        name: '蓝厄',
        cardRole: '白脊居站的生态观察员',
        meta: '41岁 | 深海生态观察员',
        bio: '驻守白脊居站十余年的生态观察员，在今夜巨影逼近、水层动荡之际，沉稳地引你共同把控第一观测位。',
        image: '/demo/explore/deepblue-observatories-character-1.png',
        id: 'demo:deepblue-observatories:character-1',
        worldId: 'deepblue-observatories',
        worldName: '深蓝群站',
      },
    ],
    featured: true,
    topics: ['ecology', 'future'],
  },
  {
    id: 'emberware-court',
    name: '瓷炭院',
    description:
      '一座人类与两三尺高成体陶偶比邻而居的老城杂院。廊下高低双层马赛克灶台上，年轻拟音师正烙着葱油饼，底下三十厘米高的柿红陶偶用慢火温瓦烘着板栗，憋笑震出的釉腔哨音把楼上那口铝水壶骗得团团转。',
    image: '/demo/explore/emberware-court-cover.png',
    category: '山海共生 · 奇幻异域',
    summary:
      '一座人类与两三尺高成体陶偶比邻而居的老城杂院。廊下高低双层马赛克灶台上，年轻拟音师正烙着葱油饼，底下三十厘米高的柿红陶偶用慢火温瓦烘着板栗，憋笑震出的釉腔哨音把楼上那口铝水壶骗得团团转。',
    story:
      '\n瓷炭院是一座藏在老城折角里的杂院，红砖旧墙被几十年的炊烟熏出一层沉润的深褐，院天井上方拉着横七竖八的晾衣绳。早年间满院呛人的白泥炭炉如今大半换成了各家门前的小煤气灶或电磁炉，但门廊底下仍码着防潮的炭饼与引火篾片。这里住着街坊，也住着成体陶偶——这些两三尺甚至尺许高的小生灵敲叩自己或开口时总带着空灵的釉腔颤音。院里的一切都在两副尺度之间迁就：洗菜池边垫着防滑的水曲柳木阶，低矮的小灶台贴着耐刮的旧马赛克瓷砖。清晨提铝壶接水、黄昏收被单碎布，人语与瓷响撞在一起，是实打实过日子的动静。\n',
    people: [
      {
        name: '禾罐',
        cardRole: '专画院落日常的陶偶',
        meta: '出窑27年',
        bio: '釉青陶身的小个子砖画创作者，声若击磬，专注院落日常。',
        image: '/demo/explore/emberware-court-character-0.png',
        id: 'demo:emberware-court:character-0',
        worldId: 'emberware-court',
        worldName: '瓷炭院',
      },
      {
        name: '佩榆',
        cardRole: '眼光毒辣的老撰稿人',
        meta: '67岁',
        bio: '曾为地方刊物撰稿的花白发老住户，眼光毒辣而心底念旧。',
        image: '/demo/explore/emberware-court-character-1.png',
        id: 'demo:emberware-court:character-1',
        worldId: 'emberware-court',
        worldName: '瓷炭院',
      },
    ],
    featured: true,
    topics: ['ecology', 'fantasy'],
  },
  {
    id: 'thinink-plains',
    name: '薄墨平原',
    image: '/demo/explore/thinink-plains-cover.webp',
    category: '山海共生 · 奇幻异域',
    summary:
      '正午烈日晒裂了巷口长卷的接缝，一只从名门婚书上逃出来的扁平焦墨猎犬正被困在干裂断崖前。快接过修卷师递来的饱墨羊毫，在裂缝间刷出一道湿润墨桥，把这团带着满城喜帖八卦的活墨引回人间市井！',
    story:
      '薄墨平原：纸墨相衔的二维聚落，与沿台相望的人间市井\n\n在沿台镇，看热闹从来得用两副眼光：抬起头，青石高台下晒着靛蓝印花布，木作坊里飘出干燥的杉木刨花香，茶寮与材料铺的伙计在日头下吆喝；低下头，顺着廊柱、桌案与照壁一路铺展的特制宣纸、粗麻布与平滑杉木漆板上，正游走着无数没有立体厚度的二维活墨生灵。\n\n那便是与沿台镇世代共生的二维世界——薄墨平原。\n',
    illustration: '/demo/explore/thinink-plains-illustration.png',
    people: [
      {
        name: '柯芬',
        cardRole: '穿梭于两维的材料商',
        meta: '43岁 | 从容精明的跨维行商',
        bio: '精明从容的沿台镇材料铺掌柜，熟谙两维贸易与纸质调配，哪怕婚书逃犬闹翻了长案也能稳稳旋紧铜夹谈买卖。',
        image: '/demo/explore/thinink-plains-character-0.png',
        id: 'demo:thinink-plains:character-0',
        worldId: 'thinink-plains',
        worldName: '薄墨平原',
      },
      {
        name: '雅图',
        cardRole: '精于拓界的路线设计师',
        meta: '36染季 | 挑剔求精的绘界勘定师',
        bio: '心高气傲的二维路线设计师，以墨蓝长角与精准拓界著称，正为疯跑的婚书墨犬踩毛了他的新接缝而大发雷霆。',
        image: '/demo/explore/thinink-plains-character-1.png',
        id: 'demo:thinink-plains:character-1',
        worldId: 'thinink-plains',
        worldName: '薄墨平原',
      },
    ],
    featured: false,
    topics: ['ecology', 'fantasy'],
  },
  {
    id: 'summerwell-village',
    name: '夏井乡',
    image: '/demo/explore/summerwell-village-cover.webp',
    category: '市井日常',
    summary:
      '太阳雨刚歇的南方喀斯特小村，十丈深的老青石井底吊着冰镇西瓜与酸梅汤。不用赶时间，拉把竹躺椅坐进穿堂风里，摇着蒲扇听蝉鸣，等傍晚那趟绿白小巴慢悠悠晃过村口。',
    story:
      '夏井乡：溶丘阵雨与古井冰西瓜\n\n要是你在城里待腻了空调房的闷气和催命似的日程表，顺着盘山水泥县道往南坐四十分钟绿白涂装的定班小巴，就能一头扎进夏井乡的夏天里。\n\n这里是一片典型的南方喀斯特溶丘洼地。浑圆低矮的灰白色石灰岩山包一个接一个，岩齿半掩在野草、葛藤和成行的柑橘林下。夏天的脾气来得快去得也快——明明头顶还晒着大日头，西边溶丘顶上飘来一团云，豆大的太阳雨就噼里啪啦砸下来；等十几分钟后雨脚一收，滚烫的水泥路和碎石坡立刻腾起白茫茫的水汽，空气里全是晒透的青草、柑橘叶和湿泥土混在一起的香气。\n\n到了这时候，村里人谁也不急着下地。家家户户把竹躺椅往堂屋穿堂风口一摆，摇着蒲扇，听屋檐滴水声渐渐慢下去，再从十丈深的老青石井里摇上一桶浸骨凉的井水，把切开的西瓜、玻璃罐装的酸梅汤和刚摘的早熟蜜橘湃得透心凉。\n',
    people: [
      {
        name: '蒋笙',
        cardRole: '往返城乡的独立发型师',
        meta: '26岁',
        bio: '往返于邻县与家乡的独立发型师，吕苔的女儿，审美敏锐、自在洒脱，喜欢在跑班车的间隙回村偷得半日清闲。',
        image: '/demo/explore/summerwell-village-character-0.png',
        id: 'demo:summerwell-village:character-0',
        worldId: 'summerwell-village',
        worldName: '夏井乡',
      },
      {
        name: '吕苔',
        cardRole: '守着柑橘林的早餐铺掌柜',
        meta: '53岁',
        bio: '经营柑橘林与路边早餐铺的爽利掌柜，手脚麻利、嘴硬心热，清晨煮粉蒸包，午后总留着井水冰凉粉招待歇脚的人。',
        image: '/demo/explore/summerwell-village-character-1.png',
        id: 'demo:summerwell-village:character-1',
        worldId: 'summerwell-village',
        worldName: '夏井乡',
      },
    ],
    featured: false,
    topics: ['everyday'],
  },
  {
    id: 'prism-city-network',
    name: '折光城网',
    image: '/demo/explore/prism-city-network-cover.webp',
    category: '未来远方',
    summary:
      '百米冷却管廊与市际轻轨层层咬合的海滨巨城。趁上城定日镜群下午三点换角维护的180秒公差，在呼啸高风里推上偏光护目镜，跟野生高空接光师一起扳动液压反光棱镜，把一束滚烫的琥珀色真阳光精准打进终年湿冷幽暗的底街花摊与球场。',
    story:
      '折光城网\n\n折光城网不是悬浮在云端的冷漠铁笼，而是一座轰鸣着湿热蒸汽、市际轨道与主干冷却管道层层咬合的活物。从盐岸吹来的海风裹着微咸的焊锡气味，市际轻轨在密集的楼宇钢梁间呼啸穿梭，将六十层以上的云廊商圈、湿热幽暗的中底层街巷与临海重工坊紧紧铆在一起。\n\n在这里，换上一副抗震义肢或装载副脑扩展早已是寻常生活，但每个人的日常都绕不开承重负荷、散热配额与接口磨损的实在账单；而在这套严丝合缝的工业管网间，普通人与合成体最拿手的本事，就是用扎实的五金手艺、街坊互助和一点促狭的默契，在冰冷的物理硬约束里翘起一角滚烫的生活乐趣。\n',
    people: [
      {
        name: '棱七',
        cardRole: '退役机体互助会组织者',
        meta: '自有人格资格19年（无生理年龄） | 退役合成维修躯体 / 自治互保组织者',
        bio: '退役换件车队维修躯体，退役躯体零件互保组织的组织者。',
        image: '/demo/explore/prism-city-network-character-0.png',
        id: 'demo:prism-city-network:character-0',
        worldId: 'prism-city-network',
        worldName: '折光城网',
      },
      {
        name: '曲弦',
        cardRole: '盐岸城的义肢店老板',
        meta: '38岁 | 盐岸独立维修工匠',
        bio: '盐岸城独立义肢店老板，经验丰富且性格直爽的资深女技工。',
        image: '/demo/explore/prism-city-network-character-1.png',
        id: 'demo:prism-city-network:character-1',
        worldId: 'prism-city-network',
        worldName: '折光城网',
      },
    ],
    featured: false,
    topics: ['future'],
  },
] as const;

type SourceWorld = (typeof sourceWorlds)[number];
type DiscoveryWorld = (typeof worldCatalog)[number];
export type StoryWorldId = SourceWorld['id'];
export type StoryCharacterId = SourceWorld['people'][number]['id'];
export type ExploreWorldId = StoryWorldId | DiscoveryWorld['id'];
export type ExploreCharacterId = StoryCharacterId | DiscoveryWorld['people'][number]['id'];

export type ExploreCharacter = {
  id: ExploreCharacterId;
  name: string;
  cardRole: string;
  meta: string;
  bio: string;
  image: string;
  avatarUrl?: string;
  voiceUrl?: string;
  voiceDuration?: number;
  greeting?: string;
  worldId: ExploreWorldId;
  worldName: string;
};

export type ExploreWorld = {
  id: ExploreWorldId;
  name: string;
  description?: string;
  summary: string;
  story: string;
  image: string;
  illustration?: string;
  category: string;
  featured: boolean;
  topics: readonly string[];
  people: readonly ExploreCharacter[];
};

const storyWorldsEn: readonly ExploreWorld[] = sourceWorlds.map((world) => {
  const copy = worldCopyEn[world.id];
  return {
    ...world,
    ...copy,
    description: 'description' in copy ? copy.description : undefined,
    people: world.people.map((person) => ({
      ...person,
      ...characterCopyEn[person.id],
      worldName: copy.name,
    })),
  };
});

function localizeWorlds(index: 0 | 1) {
  const base = '/demo/explore/discovery/';
  return worldCatalog.map((world, position) => ({
    id: world.id,
    name: world.name[index],
    image: base + world.id + '-cover.webp',
    summary: world.summary[index],
    story: world.story[index],
    category: world.topics[0],
    featured: position < 5,
    topics: world.topics,
    people: world.people.map(person => ({
      id: person.id,
      worldId: world.id,
      worldName: world.name[index],
      name: person.name[index],
      cardRole: person.role[index],
      meta: person.role[index],
      bio: person.bio[index],
      greeting: 'greeting' in person ? person.greeting[index] : undefined,
      image: base + person.media + '.webp',
      avatarUrl: base + person.media + '-avatar.webp',
      voiceUrl: base + person.media + '.mp3',
      voiceDuration: person.voiceDuration,
    })),
  } satisfies ExploreWorld));
}

const catalog = { zh: localizeWorlds(0), en: localizeWorlds(1) };
export function getWorldCatalog(locale: 'zh' | 'en') {
  return catalog[locale];
}

export function getDiscoveryWorlds(locale: 'zh' | 'en'): readonly ExploreWorld[] {
  return discoveryWorldIds.map(id => catalog[locale].find(world => world.id === id)!);
}

// Keep existing story and guided-tour destinations addressable alongside the new catalog.
export const exploreWorlds: readonly ExploreWorld[] = [...sourceWorlds, ...catalog.zh];
const englishWorlds: readonly ExploreWorld[] = [...storyWorldsEn, ...catalog.en];
export const exploreCharacters = exploreWorlds.flatMap(world => world.people);
const englishCharacters = englishWorlds.flatMap(world => world.people);

export function getExploreWorlds(locale: 'zh' | 'en') {
  return locale === 'zh' ? exploreWorlds : englishWorlds;
}

export function getExploreCharacters(locale: 'zh' | 'en') {
  return locale === 'zh' ? exploreCharacters : englishCharacters;
}
