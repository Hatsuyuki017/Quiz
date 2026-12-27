/* The same measured, typeset pages are used on screen and in the print job. */
(function (Q) {
  'use strict';
  const h = Q.esc;
  const tr = (zh,en)=>Q.lang==='en'?en:zh;
  function prompt(q) {
    return '<div class="rich exam-stem">'+Q.rich(q.question)+'</div>'+
      (q.options||[]).map(o=>'<div class="rich exam-option"><strong>'+h(o.label)+'</strong> '+Q.rich(o.text)+'</div>').join('')+
      (q.prompts||[]).map(p=>'<div class="rich">'+Q.rich(p)+'</div>').join('');
  }
  function solution(q) {
    return [[tr('参考答案','Answer'), Q.quiz.answerText(q)], [tr('解析','Explanation'),q.explanation],
      [tr('原题评分标准','Original rubric'),q.rubric]].filter(([,s])=>s).map(([label,s])=>
      '<div class="exam-solution rich"><b>'+label+'</b> '+Q.rich(s)+'</div>').join('');
  }
  const points = n => n+tr(' 分',' pt');
  function blocks(paper,rows,answers) {
    const result=[];
    const line=answers?tr('答案与解析','Solutions'):tr('姓名 __________________   学号 __________________','Name __________________   ID __________________');
    let previous;
    paper.items.forEach((item,i)=>{
      const q=rows.get(item.key).q;
      let title=i===0?`<header><h1>${h(paper.title)}</h1><div>${line}</div>
        <small>${paper.items.length} ${tr('题','questions')} · ${points(Q.examModel.total(paper.items))}</small></header>`:'';
      if(previous!==item.section){
        let end=i+1;
        while(end<paper.items.length && paper.items[end].section===item.section) end++;
        title+=`<h2>${h(item.section)} · ${points(Q.examModel.total(paper.items.slice(i,end)))}</h2>`;
        previous=item.section;
      }
      result.push(title+`<div class="exam-task"><b>${i+1}.</b><div><small>（${points(item.points)}）</small>${prompt(q)}</div></div>`);
      if(answers){
        const box=document.createElement('div');
        box.innerHTML=solution(q);
        for(const div of box.children) result.push(div.outerHTML);
      }else if(['essay','short_answer'].includes(q.type)){
        result[result.length-1]+='<div class="exam-space"></div>';
      }
    });
    return result;
  }

  async function preview(host,paper,rows,answers) {
    const parts=blocks(paper,rows,answers);
    // Trigger fonts (including math faces not used in the application shell).
    host.innerHTML='<div class="exam-sheet"><div class="exam-page">'+parts.join('')+'</div></div>';
    host.offsetWidth;
    await document.fonts?.ready;
    if(!host.isConnected) return;
    host.replaceChildren();
    let page;
    function newPage() {
      const sheet=document.createElement('section');
      sheet.className='exam-sheet';
      sheet.innerHTML='<div class="exam-page"></div><footer></footer>';
      host.append(sheet);
      page=sheet.firstElementChild;
    }
    newPage();
    for(const html of parts) {
      const block=document.createElement('div');
      block.className='exam-block';
      block.innerHTML=html;
      page.append(block);
      for(const math of block.querySelectorAll('.katex-display > .katex, .katex:not(.katex-display > .katex)')){
        const max=math.closest('.exam-task > div,.exam-solution')?.clientWidth || page.clientWidth;
        const width=Math.max(math.scrollWidth,math.getBoundingClientRect().width);
        if(width>max) math.style.zoom=String((max-2)/width);
      }
      if(page.scrollHeight>page.clientHeight && page.children.length>1) {
        newPage();
        page.append(block);
      }
      // A single indivisible long derivation must never fall off the page.
      if(page.scrollHeight>page.clientHeight) {
        const scale=(page.clientHeight-2)/block.offsetHeight;
        block.style.width=page.clientWidth+'px';
        block.style.zoom=String(scale);
      }
    }
    host.querySelectorAll('footer').forEach((el,i)=>el.textContent=(i+1)+' / '+host.children.length);
    const resize=new ResizeObserver(()=>{
      if(!host.isConnected){resize.disconnect();return;}
      for(const sheet of host.children) sheet.style.zoom=String(Math.min(1,(host.clientWidth-2)/sheet.offsetWidth));
    });
    resize.observe(host);
    host.closest('dialog').querySelector('[data-exam="print"]').disabled=false;
  }

  function print(host) {
    let win=window;
    try { if (parent!==window && parent.__omniMac) win=parent; } catch {}
    const doc=win.document;
    doc.querySelector('.exam-print-root')?.remove();
    const pages=host.cloneNode(true);
    pages.className='exam-print-root';
    if(win!==window){
      for(const css of document.querySelectorAll('link[href*="exam.css"],link[href*="katex"]')){
        if(!doc.querySelector('link[href="'+css.href+'"]')){
          const link=css.cloneNode(); link.href=css.href; doc.head.append(link);
        }
      }
    }
    doc.body.append(pages);
    win.addEventListener('afterprint',()=>pages.remove(),{once:true});
    if(win.__omniMac && win.webkit?.messageHandlers?.desktop) {
      win.webkit.messageHandlers.desktop.postMessage({type:'printExam'});
    } else win.print();
  }
  Q.examPrint={prompt,solution,preview,print};
})(window.QL);
