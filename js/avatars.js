/* Built-in portraits. Only a stable ID travels with the private profile. */
(function (root) {
  'use strict';
  const QL=root.QL;
  const ink='#312a32', cream='#fff6dc';
  const path=(d,fill)=>'<path d="'+d+'" fill="'+fill+'"/>';
  const dot=(x,y,r,fill)=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+fill+'"/>';
  const mirror=shape=>shape+'<g transform="translate(64 0) scale(-1 1)">'+shape+'</g>';
  const head=fill=>path('M6 65V42C6 25 17 15 32 15S58 25 58 42V65Z',fill);
  const eyes=(x=21,y=36,r=3)=>mirror(dot(x,y,r,ink)+dot(x-.7,y-.9,.9,'#fff'));
  const blush=mirror(path('M11 44a4.2 2.4 0 1 0 8.4 0a4.2 2.4 0 1 0-8.4 0','#f5a18a'));
  const nose=path('M28 43Q27 40 32 40T36 43L33 46Q32 47 31 46Z',ink)+
    '<path d="M32 46v1m-5 1q2 3 5-1q3 4 5 1" stroke="'+ink+'" stroke-width="1.55" stroke-linecap="round" fill="none"/>';
  const ears=fill=>mirror(path('M8 31L6 8Q6 4 10 6L29 19Z',fill)+path('M11 26L10 12L21 20Z','#f49788'));
  const snout=path('M18 50C18 34 46 34 46 50C46 61 18 61 18 50',cream);
  const portraits={
    fox:['小狐狸','Fox','#a5d5c6',
      ears('#ce6536')+head('#e87a3a')+path('M6 39Q26 37 32 49Q38 37 58 39V65H6Z',cream)+
      mirror(path('M16 30Q18 23 25 28Z','#ffdcab'))+eyes()+blush+nose],
    cat:['黑猫','Cat','#f8cf89',
      ears('#333448')+head('#333448')+path('M17 65Q32 43 47 65',cream)+
      mirror(dot(21,35,5,'#ffdb84'))+eyes(21,35,2.6)+
      '<path fill="none" stroke="#f4e8d3" stroke-width="1.5" stroke-linecap="round" d="M4 43l13 1M5 49l13-3M60 43l-13 1M59 49l-13-3M28 47q2 2 4-2q2 4 4 2"/>'+
      path('M28 41h8l-4 5Z','#f79e95')],
    bear:['棕熊','Bear','#c9d9ed',
      mirror(dot(14,20,11,'#a56448')+dot(14,20,6,'#6d4638'))+head('#ba7954')+
      snout+eyes(20,35)+blush+nose],
    rabbit:['白兔','Rabbit','#edb8bc',
      mirror(path('M12 32Q5 2 16 2Q26 2 27 30Z',cream)+path('M16 26Q10 7 16 7Q20 7 22 25Z','#f7ab9b'))+
      path('M6 65V46C6 15 58 15 58 46V65',cream)+eyes(21,39)+blush+
      '<g transform="translate(0 3)">'+nose+'</g>'],
    penguin:['企鹅','Penguin','#97c9da',
      path('M3 66Q1 9 32 9Q63 9 61 66','#263c56')+
      path('M10 65Q5 9 32 27Q59 9 54 65',cream)+eyes(22,36)+blush+
      path('M25 43Q32 35 39 43L32 49Z','#ee9438')],
    owl:['猫头鹰','Owl','#d2c7eb',
      path('M5 65Q3 41 9 26L4 11Q3 9 6 10L21 16Q32 12 43 16L58 10Q61 9 60 11L55 26Q61 41 59 65','#75546b')+
      mirror(dot(20,34,13,cream)+dot(20,34,8,'#f7c763'))+eyes(20,34,5)+
      path('M27 41L32 38L37 41L32 49Z','#f2a849')+
      '<path d="M18 52l4 4 4-4m12 0 4 4 4-4m-18 4 4 4 4-4" stroke="#dbb8ad" stroke-width="2" fill="none"/>'],
    panda:['熊猫','Panda','#bbd6a7',
      mirror(dot(14,19,11,ink))+head('#fffdf3')+
      mirror(path('M12 40Q15 26 24 29Q31 31 24 40Q15 49 12 40','#433b43')+dot(21,35,2.8,'#fff'))+
      eyes(21,35,2)+blush+nose],
    dog:['小狗','Puppy','#f0bc8a',
      head('#fff3cd')+mirror(path('M23 17Q9 8 3 29Q0 45 10 42Q14 39 15 28Z','#965136'))+
      path('M39 16Q52 18 52 35Q48 47 37 39Q31 32 39 16','#d7884f')+snout+
      path('M29 48H36V52Q32 59 29 52','#ed887f')+eyes(21,34)+blush+nose]
  };
  function svg(content) {
    return '<svg aria-hidden="true" focusable="false" viewBox="0 0 64 64">'+content+'</svg>';
  }
  function portrait(id) {
    if (id==='guest') return svg('<g fill="none" stroke="currentColor" stroke-width="3.5"><circle cx="32" cy="23" r="10"/><path d="M14 52c1-21 35-21 36 0" stroke-linecap="round"/></g>');
    const [, ,paper,drawing]=portraits[QL.validation.avatars.includes(id)?id:QL.validation.defaultAvatar];
    return svg(dot(32,32,32,paper)+drawing);
  }
  function picker(current=QL.validation.defaultAvatar) {
    const zh=QL.lang==='zh';
    return '<fieldset class="avatar-picker"><legend>'+(zh?'选择头像':'Choose an avatar')+'</legend><div class="avatar-options">'+
      QL.validation.avatars.map(id=>{
        const label=portraits[id][zh?0:1];
        return '<label class="avatar-option" title="'+label+'"><input type="radio" name="avatar" value="'+id+
          '" aria-label="'+label+'"'+(id===current?' checked':'')+'><span class="portrait">'+portrait(id)+'</span></label>';
      }).join('')+'</div></fieldset>';
  }
  QL.avatars={portrait,picker};
})(window);
