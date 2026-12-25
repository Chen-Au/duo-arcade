// 《万物皆可借》BORROWED WONDERS — 故事文本与对白数据（story）
// 归属：level-dev。纯数据 + 纯函数，无 DOM / Node API，浏览器与 Node 均可 import。
// sim.js 不读取本文件（结算文案由 sim 固定，UI 可用本文件覆盖显示）；
// 壳层 / HUD / 音频 / QA 可按需 import：CHAPTER、CHARACTERS、PROLOGUE、ACT_STORIES、
// MINIGAME_STORY、ENDING_STORY、RESULT_STORY、BARKS、HELP，以及 getActStory()。
//
// 使用建议（详见 docs/adventure/STORY.md）：
//  - 进入第一章（预卷/标题卡）→ 播 PROLOGUE 的 5 句旁白（每句 1.6–2.2s，可点击跳过）；
//  - act-change → 播 ACT_STORIES[act].card（大字）+ intro 2 句（2.5s 内）；
//  - 小游戏开始/进球/结束 → MINIGAME_STORY 的 callouts；
//  - 四灯全亮（ending）→ ENDING_STORY.beats（3.6s 镜头节拍）；
//  - 结算层 → RESULT_STORY.complete（标题「星光重聚」/ summary / badges）。
// 所有文本保持短句、可读、可跳过；不要用长教程打断游玩。

export const CHAPTER = Object.freeze({
  id: 'borrowed-wonders',
  gameId: 'borrowed-wonders',
  title: '万物皆可借',
  en: 'BORROWED WONDERS',
  chapterNo: '第一章',
  chapterTitle: '借物镇的星光',
  chapterEn: 'CHAPTER ONE · THE STARS OF BORROW-TOWN',
  tagline: '今晚，借一点星光。',
  summary: '借物镇的星光风车暗了。两只小毛球追着一只圆滚滚的小吸尘器，穿过打烊的借物铺、浮空夜市和星光钟楼，把四颗物性星借回来——也把“借”与“还”的规矩，教给了那个怕黑的小家伙。',
  players: 2,
  minutes: '15–20',
  acts: 3,
  stars: 9,
});

export const CHARACTERS = Object.freeze({
  xiaoqu: Object.freeze({
    id: 'xiaoqu',
    slot: 0,
    name: '小取',
    en: 'QUILL',
    role: '借物学徒',
    ability: '借',
    color: '#ff5c8a',
    colorName: '珊瑚粉',
    shape: '长耳朵、长尾巴的珊瑚粉毛球精灵，背一只打补丁的借物袋',
    personality: '好奇、手快、看到会发光的东西就想摸一摸；借东西从不客气，还东西从不迟到。',
    line: '“先借来用用嘛，用完一定还！”',
  }),
  xiaoyu: Object.freeze({
    id: 'xiaoyu',
    slot: 1,
    name: '小予',
    en: 'GIFT',
    role: '赠物学徒',
    ability: '予',
    color: '#3ee6ff',
    colorName: '电青',
    shape: '圆耳朵、卷尾巴的电青毛球精灵，系一条星点小围裙，口袋里插着星形笔',
    personality: '细心、温柔、有一点小坏；最会把借来的东西“放对地方”，也最爱看搭档手忙脚乱。',
    line: '“借来的东西，要交到对的人手里才算数。”',
  }),
  xixi: Object.freeze({
    id: 'xixi',
    name: '吸吸',
    en: 'SUCCY',
    role: '圆滚滚的小吸尘器',
    color: '#ffe14d',
    colorName: '暖金',
    shape: '黄铜色的小吸尘器，圆滚滚的肚子，一只会转的独眼灯，尾巴是螺旋软管',
    personality: '贪吃、怕黑、怕一个人；以为把星光吞进肚子里，夜晚就不会散场。',
    line: '“呜……吸进来，就一直是今晚了，对不对？”',
  }),
  windmill: Object.freeze({
    id: 'windmill',
    name: '星光风车',
    en: 'THE STAR WINDMILL',
    role: '借物镇的心脏',
    color: '#ffd45f',
    colorName: '星金',
    shape: '钟楼顶的四叶风车，四片叶子分别刻着浮、弹、滑、磁',
    personality: '不说话的大家伙；每晚把四种物性借给镇上的灯、桥、点心和伞。',
    line: '（它只是慢慢地转，把星光分给每一扇窗。）',
  }),
  town: Object.freeze({
    id: 'town',
    name: '借物镇',
    en: 'BORROW-TOWN',
    role: '舞台',
    color: '#a78bfa',
    colorName: '夜紫',
    shape: '午夜靛紫的小镇：打烊的借物铺、悬在云海上的夜市、黄铜与木头的钟楼',
    personality: '每一盏灯、每一座桥、每一颗布丁，都向风车借过一点什么。',
    line: '“借一点，还一点，夜里就亮一点。”',
  }),
});

/** 开场旁白（进入第一章时播放；短句，可跳过） */
export const PROLOGUE = Object.freeze([
  Object.freeze({ speaker: 'narrator', text: '借物镇的夜晚，是靠“借”亮起来的。' }),
  Object.freeze({ speaker: 'narrator', text: '星光风车把四种物性，借给镇上的灯、桥、点心和伞。' }),
  Object.freeze({ speaker: 'xiaoqu', text: '浮力借给云桥，弹力借给布丁，滑力借给冰棒，磁力借给铁桥……' }),
  Object.freeze({ speaker: 'xiaoyu', text: '那今晚，风车怎么不转了？' }),
  Object.freeze({ speaker: 'narrator', text: '一只圆滚滚的小吸尘器，把四颗物性星吞进了肚子。' }),
  Object.freeze({ speaker: 'xixi', text: '咕噜——（吸溜）' }),
  Object.freeze({ speaker: 'xiaoqu', text: '站住！那是全镇的星光！' }),
  Object.freeze({ speaker: 'xiaoyu', text: '别追啦——先看看它往哪儿跑了……是打烊的借物铺！' }),
]);

/** 三幕故事（索引与 shared/levels.js 的 ACTS 一一对应） */
export const ACT_STORIES = Object.freeze([
  Object.freeze({
    id: 'shop',
    no: 1,
    title: '打烊后的借物铺',
    en: 'AFTER HOURS',
    card: '第一幕 · 打烊后的借物铺',
    subtitle: '借一点浮力，把打烊的铺子重新点亮。',
    intro: Object.freeze([
      Object.freeze({ speaker: 'xiaoqu', text: '门没锁！吸吸钻到柜台后面去了！' }),
      Object.freeze({ speaker: 'xiaoyu', text: '看，那团气球还飘着——小取，先借一点浮力！' }),
      Object.freeze({ speaker: 'narrator', text: '小取负责“借”，小予负责“予”。云桥浮起来，路才接得上。' }),
    ]),
    beats: Object.freeze([
      Object.freeze({ at: 'cloud-bridge', speaker: 'xiaoyu', text: '云桥，起来上班啦！' }),
      Object.freeze({ at: 'high-shelf', speaker: 'xiaoqu', text: '哇——弹得好高！发条弹簧，借你一点弹力！' }),
      Object.freeze({ at: 'door', speaker: 'xiaoqu', text: '门后面有夜市的味道！' }),
    ]),
    outro: Object.freeze([
      Object.freeze({ speaker: 'narrator', text: '星门推开，夜风裹着糖炒栗子和灯笼的光涌进来。' }),
      Object.freeze({ speaker: 'xiaoyu', text: '吸吸的吸力余波……把整条浮空夜市都吹歪了。' }),
      Object.freeze({ speaker: 'xiaoqu', text: '追！别让它把夜市也吸进去！' }),
    ]),
    tips: Object.freeze([
      '小取（P1）靠近发光的物性源按 □ 借取；小予（P2）按 △ 切换物性，再按 □ 赋予。',
      '云桥、冰桥、铁桥都要小予把对应的物性“予”给它们才会动。',
      '弹跳板与地面齐平，踩上去/走过去就会被弹起来。',
    ]),
    starLore: '三枚星屑：柜台旁、过桥后的角落、弹上高架后的左端。',
  }),
  Object.freeze({
    id: 'market',
    no: 2,
    title: '浮空夜市',
    en: 'THE FLOATING MARKET',
    card: '第二幕 · 浮空夜市',
    subtitle: '把弹力踩成节拍，让冰桥滑进缺口。',
    intro: Object.freeze([
      Object.freeze({ speaker: 'xiaoqu', text: '灯笼、布丁、冰棒——还有一座会弹的球场！' }),
      Object.freeze({ speaker: 'xiaoyu', text: '吸吸把夜市的桥都吸歪了。先找弹力，再找滑力。' }),
      Object.freeze({ speaker: 'narrator', text: '这一回要分工：小取上冰台借滑力，小予在冰桥边等他。' }),
    ]),
    beats: Object.freeze([
      Object.freeze({ at: 'pudding', speaker: 'xiaoqu', text: '布丁弹弹的，像在说“借我一点弹力”！' }),
      Object.freeze({ at: 'ice-ledge', speaker: 'xiaoyu', text: '冰桥，滑过去——接住他们！' }),
      Object.freeze({ at: 'minigame', speaker: 'xixi', text: '（从摊子后面探出独眼）……你们也要玩球吗？' }),
      Object.freeze({ at: 'after-minigame', speaker: 'xiaoyu', text: '吸吸往钟楼去了！它肚子里的星光在响。' }),
    ]),
    outro: Object.freeze([
      Object.freeze({ speaker: 'narrator', text: '球赛的哨声落下，夜市重新亮起来；可天边那座钟楼，还暗着。' }),
      Object.freeze({ speaker: 'xiaoqu', text: '它吞了四颗物性星，风车当然不转——我们得把星光要回来！' }),
      Object.freeze({ speaker: 'xiaoyu', text: '不是“要回来”，是“还回去”。走，去钟楼。' }),
    ]),
    tips: Object.freeze([
      '小游戏「星光弹弹球」：双方走进夜市尽头的球场自动开始；把大星星球撞进对手的球门，先到 2 球或 50 秒领先者胜。',
      '球赛不会失败：赢了拿「弹弹王」贴纸，平局/输了也照样回主线推门。',
      '蘑菇弹跳板在夜市主岛右侧；冰台在它正上方偏右，落点要往前走一点。',
    ]),
    starLore: '三枚星屑：布丁弹跳板落点的高台、冰台上方、过冰桥后的左侧。',
  }),
  Object.freeze({
    id: 'tower',
    no: 3,
    title: '星光钟楼',
    en: 'THE STAR CLOCKTOWER',
    card: '第三幕 · 星光钟楼',
    subtitle: '把四种物性还给四盏星灯，把星光还给吸吸。',
    intro: Object.freeze([
      Object.freeze({ speaker: 'xiaoyu', text: '钟楼里全是齿轮和磁石。吸吸就躲在风车下面。' }),
      Object.freeze({ speaker: 'xiaoqu', text: '四颗物性星都在它肚子里……四盏星灯，刚好一人一半！' }),
      Object.freeze({ speaker: 'narrator', text: '小取借齐四种物性，小予把光一盏一盏还给风车。' }),
    ]),
    beats: Object.freeze([
      Object.freeze({ at: 'metal-bridge', speaker: 'xiaoqu', text: '磁力一给，悬空的铁桥就乖乖落位了！' }),
      Object.freeze({ at: 'gap', speaker: 'xiaoyu', text: '把浮力给你——我们一起跳过去！' }),
      Object.freeze({ at: 'finale', speaker: 'xiaoyu', text: '浮力灯、弹力灯、滑力灯、磁力灯……还差最后一盏！' }),
      Object.freeze({ at: 'xixi', speaker: 'xixi', text: '别、别拿走……我只想让今晚一直亮着……' }),
    ]),
    outro: Object.freeze([
      Object.freeze({ speaker: 'xiaoqu', text: '星光不是吞进肚子里才留得住的。' }),
      Object.freeze({ speaker: 'xiaoyu', text: '借来的光，要还回去；还回去，它才会照亮更多地方。' }),
      Object.freeze({ speaker: 'narrator', text: '四盏星灯全亮，星光风车重新转了起来。' }),
    ]),
    tips: Object.freeze([
      '悬空铁桥在起点层和中层之间；小予站到桥下就能赋予磁力。',
      '上层到钟楼顶的缺口：小予把浮力先后给小取和自己（按住 L1 再按 □ 强制给自己），一起起跳滑翔；也可以让小予选磁力，两人跳向锚点被吸过去。',
      '钟楼顶四性源在小取一侧（z=-2.6），四盏星灯在小予一侧（z=+1.8）；四灯全亮即终章。',
    ]),
    starLore: '三枚星屑：起点层右侧、弹上中层后的右侧、钟楼顶左侧。',
  }),
]);

export const MINIGAME_STORY = Object.freeze({
  id: 'star-bounce-ball',
  title: '星光弹弹球',
  en: 'STAR BOUNCE BALL',
  subtitle: '把大星星球撞进对手的球门！',
  sticker: '弹弹王',
  intro: Object.freeze([
    '双方获得弹力靴：跳得更高，物性能力暂时收起。',
    '把大星星球撞进对手的球门——先到 2 球，或 50 秒结束时领先者胜。',
    '平局也算平局；没有失败惩罚，打完自动回到夜市星门。',
  ]),
  callouts: Object.freeze({
    intro: Object.freeze(['星光弹弹球，准备！', '弹力靴穿好——三、二、一！']),
    go: Object.freeze(['开球！', '把星星撞过去！']),
    goalP1: Object.freeze(['小取进球！', '漂亮！星星进右门！']),
    goalP2: Object.freeze(['小予进球！', '好球！星星进左门！']),
    winP1: Object.freeze(['弹弹王诞生：小取！', '小取把星星全撞进了右门！']),
    winP2: Object.freeze(['弹弹王诞生：小予！', '小予守住了左门，还反手进了两球！']),
    draw: Object.freeze(['平局！两位都是弹弹王。', '星星说：今晚谁也没输。']),
  }),
  resultNote: '胜者获得「弹弹王」贴纸（只影响结尾小彩蛋，不影响通关）。',
});

export const ENDING_STORY = Object.freeze({
  title: '把星光还给吸吸',
  en: 'THE STARS RETURN',
  resultTitle: '星光重聚',
  resultEn: 'THE STARS RETURN',
  /** 3.6s ending 镜头的节拍（elapsedMs 为建议触发时刻） */
  beats: Object.freeze([
    Object.freeze({ at: 0, speaker: 'narrator', text: '第四盏星灯亮起——' }),
    Object.freeze({ at: 650, speaker: 'narrator', text: '星光风车，重新转了起来。' }),
    Object.freeze({ at: 1400, speaker: 'xixi', text: '呜……对不起。我只是……不想一个人关灯。' }),
    Object.freeze({ at: 2200, speaker: 'xiaoyu', text: '那就不关灯。以后你替我们守着夜市的第五盏灯，好不好？' }),
    Object.freeze({ at: 2950, speaker: 'narrator', text: '吸吸把肚子里的星光轻轻吐出来，风车把光分给了每一扇窗。' }),
  ]),
  epilogue: Object.freeze([
    '从那天起，浮空夜市多了一盏会咕噜咕噜转的暖黄色小灯。',
    '借物镇还是每晚都借：借浮力给云桥，借弹力给布丁，借滑力给冰棒，借磁力给铁桥。',
    '只是现在，大家都知道——借来的光，要记得还；还回去的时候，还会多带一点亮。',
  ]),
  xixiLamp: '第五盏灯 · 吸吸',
});

export const RESULT_STORY = Object.freeze({
  complete: Object.freeze({
    title: '星光重聚',
    en: 'THE STARS RETURN',
    summary: '四盏星灯全亮，风车重新转动；吸吸成了夜市的第五盏灯。',
    kicker: 'CHAPTER COMPLETE',
    outro: '今晚的星光，是你们一起借回来的。',
    notes: Object.freeze({
      time: '用时',
      stars: '星屑',
      mini: '星光弹弹球',
      props: '借过的物性',
      falls: '掉落次数',
      sticker: '贴纸',
    }),
  }),
  quit: Object.freeze({
    title: '先回借物铺歇一会儿',
    summary: '今晚先到这里。星光风车还在等你们回来，借物铺的灯也留着。',
    kicker: 'PAUSED · 回借物铺',
  }),
  /** 结算勋章（UI 可按条件挑选 2–3 个展示；条件为建议，不影响结算数据） */
  badges: Object.freeze([
    Object.freeze({ id: 'star-collector', title: '星屑收藏家', desc: '集齐 9 枚星屑', when: 'stars === 9' }),
    Object.freeze({ id: 'bounce-king', title: '弹弹王', desc: '星光弹弹球获胜', when: 'miniWinner === 0 || miniWinner === 1' }),
    Object.freeze({ id: 'best-duo', title: '最佳拍档', desc: '全程互相赋予物性 / 默契配合', when: 'always' }),
    Object.freeze({ id: 'all-props', title: '借物大师', desc: '四种物性全部借过', when: 'borrowed === 4' }),
    Object.freeze({ id: 'quick', title: '闪电借物', desc: '12 分钟内通关', when: 'timeMs <= 720000' }),
    Object.freeze({ id: 'light-keeper', title: '点灯人', desc: '亲手点亮四盏星灯', when: 'lamps === 4' }),
    Object.freeze({ id: 'no-fall', title: '稳稳当当', desc: '全程没有掉下去过', when: 'falls === 0' }),
    Object.freeze({ id: 'draw-king', title: '平分秋色', desc: '弹弹球打成平局', when: 'miniWinner === null && minigameDone' }),
  ]),
});

/** 短促口头禅/环境音字幕（UI/音频可按事件或时机随机取一句；全部很短） */
export const BARKS = Object.freeze({
  borrow: Object.freeze({
    float: Object.freeze(['借到浮力！轻飘飘的。', '接住一团云。']),
    bounce: Object.freeze(['借到弹力！脚底发痒。', '这根弹簧，借我用用！']),
    slick: Object.freeze(['借到滑力！站不稳啦。', '冰棒借我一点滑。']),
    magnet: Object.freeze(['借到磁力！铁的东西都靠过来了。', '马蹄磁铁，吸！']),
  }),
  apply: Object.freeze({
    float: Object.freeze(['云桥，起来上班啦！', '浮起来，浮起来。']),
    bounce: Object.freeze(['弹跳板，鼓起来！', '一、二、三——弹！']),
    slick: Object.freeze(['冰桥，滑到位！', '哧溜——接住！']),
    magnet: Object.freeze(['铁桥，落位！', '磁力一吸，乖乖下来。']),
    star: Object.freeze(['星灯，亮！', '还你一点光。']),
  }),
  already: Object.freeze(['这个借过啦，换一个！', '兜里还有，再挑挑。']),
  fizzle: Object.freeze(['哎？物性不对。', '这块不吃这个，换一个试试。']),
  star: Object.freeze(['星屑 +1！', '亮晶晶，收好。', '又捡到一颗！']),
  checkpoint: Object.freeze(['借物铺的灯记得你们。', '到这儿就算数。']),
  respawn: Object.freeze(['哎呀——没事，再来！', '借物学徒不怕摔。']),
  door: Object.freeze(['一、二、三——推！', '门开了，走！']),
  lamp: Object.freeze(['灯亮了！', '还回去的光，真好看。']),
  minigameGoal: Object.freeze(['进啦！', '好球！']),
  minigameWin: Object.freeze(['弹弹王！', '这球打得漂亮！']),
  ending: Object.freeze(['风车转了！', '星光回来了。']),
});

/** 简短操作说明（暂停/帮助面板用；完整键位以 gamepad 文档/壳层为准） */
export const HELP = Object.freeze({
  title: '怎么玩',
  goal: '小取“借”物性，小予“予”物性；两人一起把星光还回风车。',
  controls: Object.freeze([
    '左摇杆 / WASD：移动　✕ / 空格：跳（按住跳得更高）',
    '□ / E：借（小取）或 予（小予）　△ / R：切换物性',
    '○ / Q：一起推门　L1 + □ / Shift+E：小予强制给自己',
    'Options / Esc：暂停　右摇杆 / 鼠标：转视角　R3 / C：视角回正',
  ]),
  tips: Object.freeze([
    '小取靠近发光的物性源按 □ 借取；借到后物性袋共享，小予可以用 △ 切换。',
    '小予对着接收器按 □ 会优先赋予接收器；附近没有接收器时才会给队友或自己。',
    '星灯和桥都要小予把“对的物性”予过去；给错了只会 fizzle，不会有惩罚。',
    '掉下去只回最近的检查点，不扣命；卡住时可以在暂停里“重开本章”。',
  ]),
});

/** 取某一幕的故事数据（传 0/1/2 或 'shop'/'market'/'tower'） */
export function getActStory(act) {
  if (typeof act === 'number') return ACT_STORIES[Math.max(0, Math.min(ACT_STORIES.length - 1, act))] || null;
  return ACT_STORIES.find((a) => a.id === act) || null;
}

/** 取角色（'xiaoqu' | 'xiaoyu' | 'xixi' | 'windmill' | 'town'）；未知返回 null */
export function getCharacter(id) {
  return CHARACTERS[id] || null;
}

/** 按名字取说话人显示名；narrator → 旁白；未知原样返回 */
export function speakerName(speaker) {
  if (!speaker || speaker === 'narrator') return '旁白';
  return CHARACTERS[speaker]?.name || String(speaker);
}

/** 把一条对白格式化成“小取：……”（旁白不带名字） */
export function formatLine(line) {
  if (!line || typeof line.text !== 'string') return '';
  if (!line.speaker || line.speaker === 'narrator') return line.text;
  return `${speakerName(line.speaker)}：${line.text}`;
}

export default {
  CHAPTER,
  CHARACTERS,
  PROLOGUE,
  ACT_STORIES,
  MINIGAME_STORY,
  ENDING_STORY,
  RESULT_STORY,
  BARKS,
  HELP,
  getActStory,
  getCharacter,
  speakerName,
  formatLine,
};
