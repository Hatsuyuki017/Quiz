(() => {
  'use strict';

  // These are short, self-contained illustrations. Nothing here submits an
  // attempt, downloads a course, or modifies the learner's current round.
  const $ = id => document.getElementById(id);
  const plot = $('plot');
  const symbols = id => '<svg aria-hidden="true"><use href="#' + id + '"/></svg>';
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = motion.matches;
  const path = d => '<path d="' + d + '"/>';
  function point(x,y,name,accent='gold',r=25) {
    return '<g transform="translate(' + x + ' ' + y + ')" style="color:var(--' + accent + ')">' +
      '<circle r="' + (r+13) + '" fill="currentColor" opacity=".06"/>' +
      '<circle r="' + (r+5) + '" fill="var(--well)" stroke="currentColor" stroke-width="1.5"/>' +
      '<circle r="' + r + '" fill="currentColor"/>' +
      '<text class="node" y=".34em" style="--node-size:' + (r*1.14) + 'px">' + name + '</text></g>';
  }
  function trail(d, color, duration) {
    // Travelling dots follow the same SVG paths as their arrowheads.
    let result = '<path class="route" marker-end="url(#head)" d="' + d + '"/>';
    for (let i = 0; i < 9; i++) {
      result += '<circle fill="var(--' + color + ')" r="' + (4.5 - i*.35) + '" opacity="' + (1 - i*.11) +
        '"><animateMotion dur="' + duration + 's" repeatCount="indefinite" begin="' + (i*.026-duration*.52) +
        's" path="' + d + '"/></circle>';
    }
    return result;
  }
  const axes = '<g class="axis">' + path('M67 231H502l-8-5m8 5-8 5M96 254V30l-5 8m5-8 5 8') +
    '</g><text x="517" y="239">x</text><text x="79" y="38">y</text>';
  const samples = [
    {
      course:'STATX 303 · 随机过程', figure:'状态转移图', topic:'马尔可夫链',
      alt:'状态 1 以 0.5 的概率留在 1，以 0.5 转至 2。状态 2 以 0.2 转至 1，以 0.8 留在 2。',
      caption:'P ( X₂ = 1 | X₀ = 1 ) = ?',
      drawing:trail('M198 113 Q280 26 360 111','gold',2.6) +
        trail('M362 175 Q280 262 200 177','mint',3.2) +
        trail('M121 120 C22 32 20 258 119 169','gold',3.7) +
        trail('M439 120 C538 32 540 258 441 169','coral',2.9) +
        point(157,144,1,'gold',37) + point(403,144,2,'coral',37) +
        '<text x="280" y="48">0.5</text><text x="280" y="258">0.2</text>' +
        '<text x="86" y="153">0.5</text><text x="474" y="153">0.8</text>',
      question:'从状态 1 出发，经过两次转移后，处于状态 1 的概率是多少？',
      options:['0.35','0.25','0.50','0.65'], answer:0,
      hint:'第一步可能留在状态 1，也可能走到状态 2。分别计算这两条路径。',
      reason:'两条路径都能回到 1。将 1 → 1 → 1 和 1 → 2 → 1 的概率相加，得到 0.5 × 0.5 + 0.5 × 0.2 = 0.35。'
    },
    {
      course:'数学分析Ⅱ · 定积分', figure:'曲线下的面积', topic:'定积分',
      alt:'曲线 y = x² 与横轴之间从 x = 0 到 x = 2 的区域。', caption:'S = ∫₀² x² dx',
      drawing:axes + '<path class="shade" d="M96 231 Q238 231 380 79 V231Z"/>' +
        '<path class="dash" d="M380 79V231M96 79H380"/>' +
        '<path class="curve" d="M96 231Q260 231 424 28.25"/>' +
        '<text x="374" y="47">y = x²</text><text x="78" y="251">0</text><text x="380" y="259">2</text><text x="76" y="88">4</text>',
      question:'图中抛物线 y = x² 与 x 轴之间，从 0 到 2 的阴影面积是多少？',
      options:['2','4 / 3','8 / 3','4'], answer:2, hint:'先求 x² 的一个原函数，再代入积分上、下限。',
      reason:'x² 的原函数是 x³ / 3。把 2 和 0 代入后作差，面积为 8 / 3。'
    },
    {
      course:'ADSA · 数据结构', figure:'二叉搜索树', topic:'树的遍历',
      alt:'根节点 8，左子节点 3 的两个子节点是 1 和 6，右子节点 10 的右子节点是 14。', caption:'Left → Root → Right',
      drawing:'<path class="curve" d="M280 52 155 145 85 235M155 145 225 235M280 52 405 145 475 235"/>' +
        [[280,52,8],[155,145,3],[405,145,10],[85,235,1],[225,235,6],[475,235,14]].map(
          ([x,y,k],i) => point(x,y,k,['gold','mint','mint','coral','coral','coral'][i],21)).join(''),
      question:'对图中的二叉搜索树进行中序遍历，第 3 个访问的节点是哪个？',
      options:['3','6','8','10'], answer:1, hint:'按左子树、根节点、右子树的顺序，递归访问每一层。',
      reason:'先遍历以 3 为根的左子树，访问顺序为 1、3、6。接着访问 8、10、14，所以第 3 个节点是 6。'
    },
    {
      course:'STAT 3006 · 计算统计学', figure:'标准正态分布', topic:'概率密度',
      alt:'一条以 0 为中心的标准正态曲线，左半边有阴影。', caption:'Z ∼ N (0, 1)',
      drawing:'<path class="axis" d="M36 231H524l-8-5m8 5-8 5"/>' +
        '<path class="shade" d="M40 231C211 231 183 41 280 41V231Z"/>' +
        '<path class="curve" d="M40 231C211 231 183 41 280 41S349 231 520 231"/>' +
        '<path class="dash" d="M280 41V231"/><text x="280" y="260">0</text><text x="215" y="183">?</text>',
      question:'随机变量 Z 服从标准正态分布。阴影所示的概率 P(Z ≤ 0) 是多少？',
      options:['0.025','0.25','0.68','0.50'], answer:3, hint:'观察密度曲线的对称轴，曲线下的总面积是 1。',
      reason:'标准正态分布关于 0 对称，左右面积相同。因此 P(Z ≤ 0) = 1 / 2。'
    },
    {
      course:'AO · 高级优化', figure:'目标函数', topic:'无约束优化',
      alt:'开口向上的抛物线，图中标注 f(x) = (x − 3)² + 1。', caption:'f (x) = (x − 3)² + 1',
      drawing:axes + '<path class="curve" d="M113 35Q296 350 479 35"/>' +
        '<circle cx="296" cy="192.5" r="6" fill="var(--coral)"/><path class="dash" d="M296 193V231"/>' +
        '<text x="296" y="261">?</text><text x="291" y="84">f (x)</text><text x="77" y="252">0</text>',
      question:'对实数 x，目标函数 f(x) = (x − 3)² + 1 在哪一点取得最小值？',
      options:['x = 0','x = 1','x = 3','x = −3'], answer:2, hint:'平方项最小可以取多少？注意区分最小值与最小值点。',
      reason:'平方项恒非负，在 x = 3 时等于 0。所以最小值点是 x = 3，此时函数值为 1。'
    }
  ];
  const tr = QL.homeText;
  if (QL.homeEnglish) {
    const copy = [
      ['State 1 stays put or moves to 2 with equal probability. State 2 moves to 1 with probability 0.2.',
       'Starting at state 1, what is the probability of being at state 1 after two transitions?',
       'Consider both possible states after the first step.',
       'Add the probabilities of the two paths 1 → 1 → 1 and 1 → 2 → 1 to get 0.5 × 0.5 + 0.5 × 0.2 = 0.35.'],
      ['The region between y = x² and the x-axis for x from 0 to 2.',
       'What is the shaded area under y = x² between 0 and 2?',
       'Find an antiderivative and evaluate it at both endpoints.',
       'The antiderivative is x³ / 3. Subtracting the value at 0 from the value at 2 gives 8 / 3.'],
      ['Root 8 has children 3 and 10. Node 3 has children 1 and 6. Node 10 has right child 14.',
       'Which node is visited third in an in-order traversal of this binary search tree?',
       'Recursively visit the left subtree, the root, then the right subtree.',
       'The left subtree gives 1, 3, 6, followed by 8, 10, 14. The third node is 6.'],
      ['A standard normal curve centred at zero with its left half shaded.',
       'For a standard normal variable Z, what is the shaded probability P(Z ≤ 0)?',
       'The total area is 1. Look for the axis of symmetry.',
       'The curve is symmetric about zero, so the shaded half has probability 0.50.'],
      ['An upward-opening parabola with equation f(x) = (x − 3)² + 1.',
       'For which real x is f(x) = (x − 3)² + 1 minimised?',
       'How small can the squared term become?',
       'The squared term is nonnegative and vanishes at x = 3, where the minimum value is 1.']
    ];
    samples.forEach((sample,i) => {
      [sample.alt, sample.question, sample.hint, sample.reason] = copy[i];
      for (const key of ['course','figure','topic']) sample[key] = tr(sample[key]);
    });
  }
  let index = 0;
  const states = samples.map(() => ({choice:null, submitted:false, hint:false}));
  const pad = n => String(n).padStart(2,'0');
  const subject = $('subject');
  samples.forEach((sample,i) => {
    subject.add(new Option(sample.course, i));
    const chip = document.createElement('a');
    chip.className = 'logo-chip';
    chip.href = '#try';
    chip.textContent = sample.topic;
    chip.onclick = () => show(i);
    $('examples').append(chip);
  });

  function syncMotion() {
    if (paused) plot.pauseAnimations();
    else plot.unpauseAnimations();
    $('motion').innerHTML = symbols(paused ? 'play' : 'pause');
    $('motion').setAttribute('aria-label', paused ? tr('播放动画') : tr('暂停动画'));
  }
  motion.onchange = () => {
    paused = motion.matches;
    // A delayed notification that motion is allowed must not undo a new keyboard preview.
    if (paused) restoreCourse();
    syncMotion();
  };
  $('motion').onclick = () => { paused = !paused; syncMotion(); };

  function update() {
    const sample = samples[index];
    const {submitted,choice,hint} = states[index];
    $('hint').hidden = !hint || submitted;
    $('hintButton').setAttribute('aria-expanded', String(hint && !submitted));
    $('hintButton').hidden = submitted;
    const feedback = $('feedback');
    feedback.replaceChildren();
    const correct = choice === sample.answer;
    if (submitted) {
      const result = document.createElement('strong');
      result.textContent = correct ? tr('回答正确') : tr('正确答案是') + ' ' + 'ABCD'[sample.answer];
      feedback.classList.toggle('miss',!correct);
      feedback.append(result, sample.reason);
    }
    [...$('answers').children].forEach((button,i) => {
      button.setAttribute('aria-pressed', String(choice === i));
      button.disabled = submitted;
      button.classList.toggle('correct', submitted && i === sample.answer);
      button.classList.toggle('incorrect', submitted && !correct && i === choice);
    });
    $('submit').disabled = choice === null;
    $('submit').innerHTML = (submitted ? (index === samples.length-1 ? tr('回到第一题') : tr('下一题')) : tr('提交答案')) + symbols('arrow');
    $('trialNote').hidden = submitted;
    $('retry').hidden = !submitted;
  }

  function show(i) {
    const direction = i - index;
    index = (i + samples.length) % samples.length;
    const sample = samples[index];
    subject.value = String(index);
    [...$('examples').children].forEach((chip,n) => chip.setAttribute('aria-current', n === index ? 'true' : 'false'));
    $('courseName').textContent = sample.course;
    $('wheelPrev').textContent = samples[(index + samples.length - 1) % samples.length].course;
    $('wheelNext').textContent = samples[(index + 1) % samples.length].course;
    const drum = $('wheelDrum');
    drum.classList.remove('spin-up', 'spin-down');
    if (direction && !motion.matches) {
      void drum.offsetWidth;
      drum.classList.add(direction > 0 ? 'spin-down' : 'spin-up');
    }
    $('counter').textContent = pad(index+1) + ' / ' + pad(samples.length);
    $('figureName').textContent = sample.figure;
    $('motion').hidden = index !== 0;
    plot.setAttribute('aria-label', sample.alt);
    plot.innerHTML = '<defs><marker id="head" markerWidth="9" markerHeight="8" refX="8" refY="4" orient="auto"><path d="M0 0 9 4 0 8 2 4Z" fill="var(--ink)"/></marker></defs>' + sample.drawing;
    syncMotion();
    $('caption').textContent = sample.caption;
    $('topic').textContent = sample.topic;
    $('prompt').textContent = sample.question;
    $('hint').textContent = sample.hint;
    $('answers').replaceChildren();
    sample.options.forEach((option,i) => {
      const button = document.createElement('button');
      const letter = document.createElement('span');
      letter.textContent = 'ABCD'[i];
      button.append(letter, option);
      button.onclick = () => { states[index].choice = i; update(); };
      $('answers').append(button);
    });
    update();
  }
  // The headline temporarily previews the next course. Keep each example's
  // choice, hint and feedback in states, and leave a focused exercise alone.
  const courseLink = document.querySelector('.hero-who');
  const caption = courseLink.querySelector('.who-caption');
  let previous = null;
  function previewCourse() {
    courseLink.classList.add('is-highlighted');
    if (previous || motion.matches || $('try').querySelector(':focus-visible')) return;
    previous = {index, caption:caption.textContent};
    show(index + 1);
    caption.textContent = tr('示例题') + ' · ' + samples[index].topic;
  }
  function restoreCourse() {
    courseLink.classList.remove('is-highlighted');
    if (!previous) return;
    caption.textContent = previous.caption;
    show(previous.index);
    previous = null;
  }
  courseLink.addEventListener('pointerenter', e => {
    if (e.pointerType !== 'touch') previewCourse();
  });
  courseLink.addEventListener('focus', () => {
    if (courseLink.matches(':focus-visible')) previewCourse();
  });
  function leaveCourse() {
    if (!courseLink.matches(':focus-visible')) restoreCourse();
  }
  courseLink.addEventListener('pointerleave', leaveCourse);
  // WebKit can skip pointerleave when show() replaces the last hovered answer.
  document.addEventListener('pointerover', e => {
    if (courseLink.classList.contains('is-highlighted') && !courseLink.contains(e.target)) leaveCourse();
  });
  courseLink.addEventListener('blur', restoreCourse);
  courseLink.addEventListener('click', restoreCourse);
  $('try').addEventListener('pointerenter', restoreCourse);
  window.addEventListener('blur', restoreCourse);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') restoreCourse(); });

  $('hintButton').onclick = () => { states[index].hint = !states[index].hint; update(); };
  $('submit').onclick = () => {
    if (states[index].submitted) {
      show(index+1);
      $('answers').firstElementChild.focus({preventScroll:true});
    } else {
      states[index].submitted = true;
      update();
    }
  };
  $('retry').onclick = () => {
    states[index] = {choice:null,submitted:false,hint:false};
    update();
    $('answers').firstElementChild.focus({preventScroll:true});
  };
  $('next').onclick = () => show(index+1);
  $('prev').onclick = () => show(index-1);
  subject.onchange = () => show(Number(subject.value));
  let lastWheel = -Infinity;
  subject.addEventListener('wheel', e => {
    if (e.ctrlKey || Math.abs(e.deltaY) < 2) return;
    e.preventDefault();
    if (e.timeStamp - lastWheel < 280) return;
    lastWheel = e.timeStamp;
    show(index + Math.sign(e.deltaY));
  }, {passive:false});
  show(0);
})();
