// Translate only the static homepage and its local demos. Imported
// questions, notes and saved attempts never enter this dictionary.
(() => {
  'use strict';
  const english = QL.store.pref('lang', 'zh') === 'en';
  QL.homeEnglish = english;
  const copy = {
    'Quiz Ledger · 大学课程题库与练习':'Quiz Ledger · University question banks and practice',
    '主导航':'Main navigation', '产品功能':'Features', '互动试题':'Interactive examples',
    '查看图解，试答五道例题':'Explore five illustrated questions',
    '课程题库':'Course banks', '按学校、课程和学期筛选':'Filter by university, course and term',
    '错题复习':'Mistake review', '查看错误率和复习记录':'Track mistakes and review history',
    '试卷与题单':'Papers and question sets', '进入题库，按专题组卷':'Build practice papers by topic',
    '练习配色':'Palettes', '登录与同步':'Sign in and sync', '切换配色':'Change palette',
    '选择配色':'Choose a palette', '搜索配色':'Search palettes', '可用配色':'Available palettes',
    '没有找到这套配色':'No matching palettes', '登录':'Sign in', '打开题库':'Practise',
    '导航菜单':'Navigation menu', '浏览大学课程题库':'Browse university courses',
    '从一道题开始，吃透一门课':'Start with one question. Master a course.',
    '从':'Start with', '一道题':'one question', '开始':'', '吃透':'Master', '一门课':'a course',
    '重播「一道题」输入与框选动效':'Replay typing and selection of one question',
    '点击重播输入与框选动效':'Replay typing and selection',
    '一门课，浏览课程题库':'Browse course banks', '选课 · 组卷 · 错题复习':'Choose · Practise · Review',
    '知识点 & 榜单':'Topics & charts', '与 Omni 同步':'Sync with Omni',
    '统一账户、校园邮箱与跨端练习':'One account across devices',
    '试用不同的纸张与墨色':'Try different paper and ink colours',
    '历年高频真题与匿名高频错题榜':'Past papers & difficulty',
    '按课程找题，从榜单一键组卷。':'Build a paper from the charts. ',
    '交卷后，带着笔记重练错题。':'Review your mistakes with your notes.',
    '免费开始练习':'Practise for free', '试做一道题':'Try a question', '11 种题型':'11 question types',
    '从榜单挑题组卷':'Build your own paper',
    '按知识点挑题，或把整张榜单加入组卷篮。调好题序和分值，存成题单或打印成卷。':'Pick by topic or add a whole chart. Adjust the order and points, then save your list or print a paper.',
    '历年高频真题 Top 20':'Recurring questions · Top 20',
    '在两套及以上真题卷中出现的题目，按卷数排名。访客也能点开原卷看解析。':'Ranked by appearances in distinct papers, with at least two required. Guests can view solutions.',
    '匿名高频错题榜 Top 20':'Most marked difficult · Top 20',
    '登录后可标记或撤销难题。每人每题只计一次，满 3 人匿名上榜，答错不会自动计入。':'Sign in to mark or unmark a question. Three people must mark it to list it anonymously. Wrong answers never count.',
    '数学物理方程':'Equations of Mathematical Physics', '切换榜单示例':'Choose a sample chart',
    '真题榜':'Past papers', '难题榜':'Difficulty', '模拟组卷篮':'Demo basket',
    '清空模拟组卷篮':'Clear demo basket','加入模拟组卷篮':'Add to demo basket','移出模拟组卷篮':'Remove from demo basket',
    '全部加入':'Add all', '已全部加入':'All added',
    '两榜选题自动去重，演示不影响练习记录。':'Duplicates are skipped. The demo leaves your practice record untouched.',
    '历年榜节选 · 30 套真题':'Sample from 30 past papers', '难题榜示例 · 模拟人数':'Simulated counts',
    '按标记人数排序':'By marks', '变系数方程的标准形':'Variable coefficients',
    '含混合导数的方程化简':'Mixed derivatives', '右行波的初始条件':'Right-travelling waves',
    '调和函数的最大值原理':'The maximum principle', '圆心处的调和函数值':'Values at the centre of a disc',
    '换个设备，接着练':'Pick up where you left off',
    '在 Quiz Ledger 和 Omni 云端登录同一账户，练习记录、收藏、难题标记和组卷篮都跟着你。':'Use the same account in Quiz Ledger and Omni online to sync practice history, favourites, difficulty marks and your basket.',
    '登录或注册':'Sign in or register', '到 Omni 练习':'Practise in Omni',
    '怎样获取另一端的进度？':'How do I get the latest progress?',
    '在新设备的「个人主页」或「我的账户」点「同步 / 获取更新」，再打开课程。访客进度和 Mac 离线空间保留在本机。':'On the other device, select “Sync / fetch latest” in your profile or account, then reopen the course. Guest progress and offline Mac workspaces stay on the device.',
    '可以用邮箱验证码登录吗？':'Can I sign in with an email code?',
    '注册时先验证邮箱，再设置用户名和密码。之后可用密码或已验证主邮箱收到的验证码登录。个人设备可勾选「保持登录状态」，正常使用时自动续期 365 天。':'Verify your email, then choose a username and password. Sign in with a password or a code sent to your verified primary address. On a personal device, stay signed in for 365 days, renewed as you use it.',
    '怎样获得校园邮箱认证？':'How do I verify a university address?',
    '普通邮箱也能注册。你可以在个人主页另行绑定校园邮箱，选学校补全后缀，或直接输入完整地址。徽章只表示你能使用该邮箱。':'Register with any email, then add a university address under Profile. Choose a university to complete the domain or enter the full address. The badge only confirms access to that mailbox.',
    '阿德莱德大学':'Adelaide University',
    '随堂练习':'Practice', '滚动或点选示例题':'Scroll or click to change example',
    '示例题':'Example', '切换示例题':'Change example', '上一题':'Previous question', '下一题':'Next question',
    '暂停动画':'Pause animation', '播放动画':'Play animation', '单选题':'Choose one', '提示':'Hint',
    '试做不计入正式练习记录':'This demo does not affect your record', '再做一次':'Try again',
    '回答正确':'Correct', '正确答案是':'Answer', '提交答案':'Check answer', '回到第一题':'First question',
    '从一道例题认识一门课':'Explore a course through a sample question',
    '找到你这学期的课':'Find your courses for this term',
    '从一门课开始，也可以在题库里把不同课程的题目组合成一轮练习。':'Start with one course or mix questions from several courses into a single practice set.',
    '按学校筛选':'Filter by university', '搜索课程、代码或学期':'Search by course, code or term',
    '显示更多':'Show more', '全部':'All', '中国海洋大学':'Ocean University of China',
    '暂时无法载入课程目录，直接打开题库 ↗':'Course list unavailable. Open the banks ↗',
    '没有找到相关课程，清除筛选':'No courses found. Clear filters',
    '收起题库 ↑':'Show fewer ↑', '展开全部题库 ↓':'Show all courses ↓',
    '再做一遍，直到会做':'Practise until it sticks',
    '正式练习里，错误率高于 30% 的题会自动加入错题集。重做后，错误率降到 30% 或更低，这道题就会移出。':'Questions with an error rate above 30% enter your review set. When the rate drops to 30% or below, they leave the set.',
    '试着连续答对两次，看看这道题的错误率怎么变。':'Try two correct answers in a row to see how the rate changes.',
    '查看我的错题集':'Open my review set', '错题集模拟':'Review simulation', '重置模拟':'Reset simulation',
    '错误率':'Error rate', '又答错了':'Incorrect', '这次答对了':'Correct', '仍在错题集':'Still in review',
    '已移出错题集':'Removed from review', '给练习册换张纸':'Pick your paper',
    '点选配色即可预览。进入题库后，你可以继续用这套配色做题。':'Preview a palette here and keep it when you start practising.',
    '精选配色':'Featured palettes', '开始练习':'Start practising', '今天，先做一道题':'Try one question today',
    '进入 Quiz Ledger':'Open Quiz Ledger', '浏览课程题库':'Browse courses',
    '移动或拖动探索轨道 · 点击脉冲加速':'Drag to explore or click to speed up',
    '分享题库':'Share a bank', '使用文档':'Docs', '回到顶部 ↑':'Back to top ↑',
    'STATX 303 · 随机过程':'STATX 303 · Stochastic Processes', '状态转移图':'State transitions', '马尔可夫链':'Markov chains',
    '数学分析Ⅱ · 定积分':'Analysis II · Integrals', '曲线下的面积':'Area under a curve', '定积分':'Definite integrals',
    'ADSA · 数据结构':'ADSA · Data structures', '二叉搜索树':'Binary search tree', '树的遍历':'Tree traversal',
    'STAT 3006 · 计算统计学':'STAT 3006 · Computational Statistics', '标准正态分布':'Standard normal distribution', '概率密度':'Probability density',
    'AO · 高级优化':'AO · Optimisation', '目标函数':'Objective function', '无约束优化':'Unconstrained optimisation',
    '高等代数I':'Advanced Algebra I', '高等代数Ⅱ':'Advanced Algebra II', 'C程序设计':'Programming in C',
    '数学分析Ⅱ':'Mathematical Analysis II', '数学分析Ⅲ':'Mathematical Analysis III',
    '大学物理Ⅲ1':'University Physics III–1', '大学物理Ⅲ2':'University Physics III–2',
    '常微分方程':'Ordinary Differential Equations', '实变函数':'Real Analysis', '复变函数':'Complex Analysis',
    '优化与运筹学':'Optimisation and Operations Research', '马克思主义基本原理':'Basic Principles of Marxism',
    '当代政府与市场':'Government and Markets', '毛泽东思想和中国特色社会主义理论体系概论':'Mao Zedong Thought and Socialism with Chinese Characteristics',
    '习近平新时代中国特色社会主义思想概论':'Xi Jinping Thought on Socialism with Chinese Characteristics for a New Era'
  };
  QL.homeText = text => english && Object.hasOwn(copy, text) ? copy[text] : text;
  if (english) document.documentElement.lang = 'en';
  document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.getElementById('language');
    toggle.addEventListener('click', () => {
      QL.store.setPref('lang', english ? 'zh' : 'en');
      location.reload();
    });
    const chosen = QL.store.pref('lang', null);
    if (chosen === 'zh' || chosen === 'en') {
      for (const link of document.querySelectorAll('a[href^="https://account.hatsuyuki.app/"],a[href^="https://omnii.dev/omni/"]')) {
        const url = new URL(link.href);
        url.searchParams.set('lang',chosen);
        link.href = url.href;
      }
    }
    if (!english) return;
    toggle.lang = 'zh-CN';
    toggle.textContent = '中文';
    document.title = QL.homeText(document.title);
    document.querySelector('meta[name="description"]').content = 'Build practice sets from past papers and the anonymous difficulty chart. Sync practice history, marks and your basket with Omni.';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const key = node.data.trim();
      if (Object.hasOwn(copy, key)) node.data = node.data.replace(key, copy[key]);
    }
    for (const attr of ['title','placeholder','aria-label']) {
      for (const el of document.querySelectorAll('[' + attr + ']')) {
        el.setAttribute(attr, QL.homeText(el.getAttribute(attr)));
      }
    }
  });
})();
