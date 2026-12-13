/* Built-in portraits. Private profiles store the drawing ID and background ID. */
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
  const white='#fffdf2', navy='#293554', gold='#ffbd3b', coral='#ed5d54', leaf='#267960', sky='#57bfe2';
  const line=(d,color=ink,w=2.5)=>'<path d="'+d+'" stroke="'+color+'" stroke-width="'+w+'" stroke-linecap="round" stroke-linejoin="round" fill="none"/>';
  const rect=(x,y,w,h,r,fill)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'" fill="'+fill+'"/>';
  const rotate=(angle,shape)=>'<g transform="rotate('+angle+' 32 32)">'+shape+'</g>';
  const orbit=(n,shape)=>Array.from({length:n},(_,i)=>rotate(i*360/n,shape)).join('');
  const smile=(x,y)=>mirror(dot(x,y,2,navy))+line('M28 '+(y+3)+'q4 5 8 0',navy,2);
  const star=(x,y,r)=>'<g transform="translate('+x+' '+y+') scale('+r/10+')">'+path('M0 -10Q1 -1 9 0Q1 1 0 10Q-1 1 -9 0Q-1 -1 0 -10',white)+'</g>';
  const bud=path('M31 24Q29 8 50 9Q45 25 31 24',leaf);
  Object.assign(portraits,{
    sunflower:['向日葵','Sunflower','#b2dbcd',orbit(12,rect(26,5,12,21,6,gold))+dot(32,32,16,'#8f4c30')+
      mirror(dot(26,30,2,cream))+line('M28 36q4 4 8 0',cream,2)],
    sprout:['新芽','Sprout','#f4d69b',line('M32 44V26',leaf,4)+path('M32 36Q11 37 9 17Q30 16 32 36',leaf)+
      path('M30 29Q31 9 55 10Q51 31 30 29','#6cab45')+path('M13 39H51L45 57H19Z','#bf533d')+
      rect(11,36,42,8,3,'#ef8957')+smile(25,47)],
    cactus:['仙人掌','Cactus','#ffccaa',rect(22,8,20,51,10,leaf)+line('M26 42Q11 44 11 29M39 35Q53 36 53 23',leaf,9)+
      line('M30 42v12M36 42v9','#61ae7f',2)+dot(40,13,7,coral)+dot(40,13,3,gold)+mirror(dot(27,28,2,cream))+line('M30 32q2 3 4 0',cream,2)],
    mushroom:['蘑菇','Mushroom','#c9e1ae',rect(17,23,30,33,12,cream)+path('M6 32C10 0 54 0 58 32Q58 38 32 36Q6 38 6 32',coral)+
      dot(32,19,7,white)+mirror(dot(15,28,4,cream))+smile(25,43)],
    peach:['蜜桃','Peach','#b1e0d4',bud+path('M32 23C5 8 -4 45 32 56C68 45 59 8 32 23','#ff877c')+
      path('M32 23Q48 30 33 54Q54 33 32 23','#d44e5c')+line('M15 32q1-6 8-7',cream,4)],
    cherry:['樱桃','Cherries','#f7d9a7',line('M18 41Q31 22 34 12Q32 25 46 41',leaf,3)+
      path('M33 12Q19 3 11 21Q23 24 33 12',leaf)+mirror(dot(19,42,12,'#c52c50')+dot(16,38,3,'#ffaaa3'))],
    whale:['蓝鲸','Whale','#bce7ec',line('M25 20Q25 10 18 11M28 20Q28 9 35 8','#379dd1',3)+
      path('M6 36Q12 10 40 31Q47 38 51 32Q43 30 43 20Q53 21 54 27L62 21Q62 32 56 33Q53 56 23 53Q4 50 6 36','#3466a4')+
      path('M6 38Q23 52 46 46Q35 57 16 51Q7 47 6 38',white)+dot(18,33,3,navy)+dot(17,32,1,white)+path('M26 40Q30 56 41 52','#4897d5')],
    bee:['蜜蜂','Bee','#c7d4fa',mirror(dot(23,23,11,white))+rect(9,23,46,31,16,gold)+
      path('M31 23H39V54H31ZM45 24Q60 38 45 53Z',navy)+dot(18,36,2.5,navy)+line('M14 42q4 5 8 0',navy,2)+line('M21 24l-5-8',navy,2)+dot(16,16,3,navy)],
    planet:['土星','Saturn','#424a83',star(16,13,6)+star(50,50,5)+rotate(-25,dot(32,32,19,'#ef835e')+
      path('M14 28Q31 33 50 28L51 34Q32 39 13 34Z',gold)+line('M15 26C-9 30 3 38 32 38S73 30 49 26',cream,4)+line('M22 20l7 1',cream,3))],
    rocket:['火箭','Rocket','#394062',star(13,30,5)+star(42,49,7)+rotate(38,path('M24 42Q24 54 32 62Q40 54 40 42',gold)+
      path('M12 51Q12 30 32 29Q52 30 52 51L32 43Z',coral)+path('M32 3Q49 17 41 44H23Q15 17 32 3',white)+
      path('M32 3Q40 10 42 18H22Q24 10 32 3',coral)+dot(32,28,7,navy)+dot(32,28,4.5,sky))],
    astronaut:['宇航员','Astronaut','#6785af',star(10,14,5)+star(55,44,6)+rect(15,42,34,26,10,white)+rect(24,51,16,10,3,navy)+
      rect(5,23,54,14,4,coral)+dot(32,29,22,white)+rect(13,19,38,23,11,navy)+line('M19 30q1-6 9-6',sky,3)+star(41,34,4)+dot(29,56,2,coral)],
    comet:['流星','Shooting star','#5b528b',star(46,34,7)+star(29,10,4)+
      line('M23 40L52 12',coral,9)+line('M27 46L47 26',gold,5)+line('M16 34L37 14',white,4)+
      path('M20 21L27 30L39 30L32 40L36 52L24 49L14 56L13 44L4 36L16 32Z','#ffda68')+dot(18,39,1.8,navy)+dot(27,39,1.8,navy)+line('M21 43q2 2 4 0',navy,1.5)],
    moon:['弯月','Moon','#384666',star(41,17,7)+star(51,29,4)+path('M32 8C1 8 0 54 32 55Q51 55 56 37Q21 48 32 8',gold)+
      line('M16 33q4 5 8 0',navy,2)+dot(17,40,3,coral)],
    robot:['机器人','Robot','#b2e0da',line('M32 12v9',navy,3)+dot(32,10,5,coral)+rect(4,28,56,14,4,coral)+
      rect(9,17,46,37,10,white)+rect(13,23,38,20,7,navy)+mirror(rect(21,29,5,9,2.5,sky))+line('M28 48h8',navy,2)],
    ufo:['飞碟','UFO','#544a75',star(10,18,5)+star(50,14,5)+path('M24 40L13 64H51L40 40','#ffe597')+
      dot(32,32,17,white)+dot(32,32,14,'#7dded8')+smile(26,26)+rect(4,31,56,14,7,navy)+mirror(dot(16,38,3,gold))+dot(32,38,3,coral)],
    sun:['太阳','Sun','#b2dff1',orbit(10,rect(30,4,4,9,2,'#eb7833'))+dot(32,32,18,gold)+smile(25,31)+
      mirror(dot(21,36,2.5,'#f58246'))],
    book:['书本','Book','#99c8be',path('M6 18H58V51Q44 48 32 53Q20 48 6 51Z',navy)+
      mirror(path('M32 19Q19 13 9 15V46Q20 44 32 49Z',white)+line('M15 24l10 2M15 31l10 2M15 38l7 1','#9a806b',2))+
      path('M39 16L47 15V34L43 30L39 35Z',coral)],
    camera:['相机','Camera','#edbc97',rect(19,13,26,13,4,navy)+rect(7,19,50,32,6,navy)+rect(7,19,50,11,4,white)+
      dot(32,35,13,white)+dot(32,35,10,'#485a7e')+dot(32,35,7,navy)+dot(29,32,3,sky)+dot(49,25,2.5,coral)],
    headphones:['耳机','Headphones','#e2c1dd',line('M11 38V33C11 5 53 5 53 33V38',navy,6)+
      mirror(rect(7,30,15,22,6,navy)+rect(17,29,7,24,3,coral))+line('M33 40V23l7 2',white,3)+dot(30,40,4.5,white)],
    gamepad:['手柄','Gamepad','#bbd7f5',path('M8 27Q10 13 25 19H39Q54 13 56 27L61 46Q61 59 42 43H22Q3 59 3 46Z',navy)+
      line('M15 31h12M21 25v12',white,4)+dot(41,34,3,coral)+dot(48,28,3,gold)+line('M29 21h6','#8798bb',2)],
    paint:['画板','Paint palette','#8bc2bf',path('M34 8C3 8 -2 47 25 55Q37 59 35 46Q34 38 48 39C67 38 56 8 34 8',cream)+
      dot(17,37,5,'#3884c8')+dot(18,24,5,leaf)+dot(30,17,5,gold)+dot(44,22,5,coral)+dot(25,47,4,'#8a61b4')],
    coffee:['咖啡','Coffee','#edc08e',line('M43 26H48Q62 29 48 40H40',white,5)+path('M10 22H47Q48 51 29 51Q10 51 10 22',white)+
      line('M14 53H48',navy,3)+line('M21 17q-4-3 0-7M30 17q-4-3 0-7',white,3)+
      path('M28 44C5 25 28 26 28 33C28 26 51 25 28 44',coral)],
    piano:['钢琴','Piano','#f3b4a9',rotate(-15,rect(7,13,50,38,5,navy)+[10,19,28,37,46].map(x=>rect(x,20,8,28,1,white)).join('')+
      [15,24,42].map(x=>rect(x,20,7,16,1,navy)).join('')+line('M29 17h6',coral,2))],
    ball:['篮球','Basketball','#9bc0cc',rotate(25,dot(32,32,23,'#f28239')+line('M9 32H55M32 9V55M16 16Q31 32 16 48M48 16Q33 32 48 48',navy,2.6))]
  });
  function svg(content) {
    return '<svg aria-hidden="true" focusable="false" viewBox="0 0 64 64">'+content+'</svg>';
  }
  const {avatars,avatarGroups,avatarColors,defaultAvatar,defaultAvatarColor}=QL.validation;
  const groups={animals:['动物','Animals'],nature:['自然','Nature'],space:['太空','Space'],hobbies:['爱好','Hobbies']};
  const colors={
    auto:['原色','Original'],rose:['蔷薇','Rose','#f6b7c3'],peach:['杏橙','Apricot','#f6bb8c'],
    gold:['麦黄','Wheat','#fae091'],lime:['青梨','Pear','#bfda8f'],mint:['薄荷','Mint','#8dd7bc'],
    ice:['冰川','Glacier','#95dded'],blue:['晴空','Sky','#96b9f1'],lilac:['丁香','Lilac','#c7b4ed'],
    grape:['葡萄','Grape','#99599e'],sand:['沙丘','Sand','#e2d4bf'],slate:['靛青','Indigo','#566486']
  };
  const label=entry=>entry[QL.lang==='zh'?0:1];
  function portrait(id,color) {
    if (id==='guest') return svg('<g fill="none" stroke="currentColor" stroke-width="3.5"><circle cx="32" cy="23" r="10"/><path d="M14 52c1-21 35-21 36 0" stroke-linecap="round"/></g>');
    const [, ,paper,drawing]=portraits[avatars.includes(id)?id:defaultAvatar];
    const fill=avatarColors.includes(color) && colors[color][2];
    return svg(dot(32,32,32,fill || paper)+drawing);
  }
  function radio(name,id,text,checked,visual) {
    return '<label class="avatar-option" title="'+text+'"><input type="radio" name="'+name+'" value="'+id+
      '" aria-label="'+text+'"'+(checked?' checked':'')+'>'+visual+'</label>';
  }
  function caption(id,color) {
    return label(portraits[id])+' · '+label(colors[color]);
  }
  function picker(current,color) {
    if (!avatars.includes(current)) current=defaultAvatar;
    if (!avatarColors.includes(color)) color=defaultAvatarColor;
    const active=key=>avatarGroups[key].includes(current);
    return '<fieldset class="avatar-picker"><legend>'+label(['选择头像','Choose an avatar'])+'</legend>'+
      '<div class="avatar-studio"><div class="avatar-summary"><span class="portrait">'+portrait(current,color)+
      '</span><span aria-live="polite">'+caption(current,color)+'</span></div><div class="avatar-controls">'+
      '<div class="avatar-colors" role="group" aria-label="'+label(['背景色','Background color'])+'">'+avatarColors.map(id=>
        radio('avatarColor',id,label(colors[id]),id===color,'<span class="swatch"'+(colors[id][2]?' style="background:'+colors[id][2]+'"':'')+'></span>')
      ).join('')+'</div><div class="avatar-groups" role="group" aria-label="'+label(['头像分类','Collections'])+'">'+
      Object.keys(groups).map(key=>'<button type="button" data-act="avatar-group" data-arg="'+key+'" aria-pressed="'+active(key)+'">'+label(groups[key])+'</button>').join('')+
      '</div>'+Object.entries(avatarGroups).map(([key,ids])=>
        '<div class="avatar-options" data-collection="'+key+'"'+(active(key)?'':' hidden')+'>'+ids.map(id=>
          radio('avatar',id,label(portraits[id]),id===current,'<span class="portrait">'+portrait(id,color)+'</span>')
        ).join('')+'</div>'
      ).join('')+'</div></div></fieldset>';
  }
  // Keep both radio groups intact so browsing collections never changes the selection.
  function group(key,button) {
    const field=button.closest('.avatar-picker');
    field.querySelectorAll('[data-collection]').forEach(row=>{row.hidden=row.dataset.collection!==key;});
    field.querySelectorAll('.avatar-groups button').forEach(tab=>tab.setAttribute('aria-pressed',String(tab===button)));
  }
  function update(input) {
    const field=input.closest('.avatar-picker');
    const id=field.querySelector('[name="avatar"]:checked').value;
    const color=field.querySelector('[name="avatarColor"]:checked').value;
    field.querySelector('.avatar-summary .portrait').innerHTML=portrait(id,color);
    field.querySelector('[aria-live]').textContent=caption(id,color);
    if (input.name==='avatarColor') field.querySelectorAll('[name="avatar"]').forEach(option=>{
      option.nextElementSibling.innerHTML=portrait(option.value,color);
    });
  }
  QL.avatars={portrait,picker,group,update};
})(window);
