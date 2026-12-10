const socialPlatforms = [
  {name:'Discord',icon:'M19.7 5.2a17 17 0 0 0-4.2-1.3l-.6 1.2a16 16 0 0 0-5.8 0l-.6-1.2a17 17 0 0 0-4.2 1.3C1.8 9.1.9 13.1 1.2 17a17 17 0 0 0 5.2 2.7l1.1-1.8-1.7-.8.4-.3a13 13 0 0 0 11.6 0l.4.3-1.7.8 1.1 1.8a17 17 0 0 0 5.2-2.7c.4-4.5-.9-8.5-3.1-11.8ZM8.5 14.8c-1 0-1.7-.9-1.7-2s.7-2 1.7-2 1.8.9 1.7 2c0 1.1-.7 2-1.7 2Zm7 0c-1 0-1.7-.9-1.7-2s.7-2 1.7-2 1.8.9 1.7 2c0 1.1-.7 2-1.7 2Z'},
  {name:'Telegram',icon:'M21.8 3.7 18.4 20c-.2 1.2-.9 1.4-1.8.8l-5.2-3.9-2.6 2.5c-.3.3-.5.5-1 .5l.4-5.3L18 5.8c.4-.4-.1-.6-.6-.3L5.3 13.1.8 11.7c-1-.3-1-1 .2-1.5L20.5 2.7c.9-.4 1.6.2 1.3 1Z'},
  {name:'X',icon:'M18.9 2h3.4l-7.4 8.5L23.6 22h-6.8l-5.4-7.1L5.1 22H1.7l8.1-9.3L1.4 2h7l4.9 6.5L18.9 2Zm-1.2 18h1.9L7.4 3.9h-2L17.7 20Z'}
];
function socialFooter(settings={}){
  const links=socialPlatforms.filter(({name})=>settings[name.toLowerCase()]).map(({name,icon})=>{
    const href=esc(settings[name.toLowerCase()]);
    return '<a href="'+href+'" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="'+icon+'"/></svg>'+name+'</a>';
  });
  return '<div class="site-social">'+(links.length?'<nav class="social-links" aria-label="DogeMine social media">'+links.join('')+'</nav>':'')+
    '<small>© '+new Date().getUTCFullYear()+' DogeMine. All rights reserved.</small></div>';
}
