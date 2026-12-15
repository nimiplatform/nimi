export function loadOddBureauFont(): void {
  const id = 'nimi-font-odd-bureau';
  if (document.getElementById(id)) return;
  const stylesheet = document.createElement('link');
  stylesheet.id = id;
  stylesheet.rel = 'stylesheet';
  stylesheet.href = 'https://fonts.googleapis.com/css2?family=ZCOOL+QingKe+HuangYou&display=swap';
  document.head.appendChild(stylesheet);
}
