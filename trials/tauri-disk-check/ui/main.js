// Sample data: drive letter, size in GB, used GB.
const DRIVES = [['C', 476, 391], ['D', 931, 212], ['E', 58, 57]];
// A number with its unit, kept left to right inside Hebrew.
const gb = (n) => `\u200E${n} GB\u200E`;

for (const [letter, total, used] of DRIVES) {
  const drive = document.createElement('section');
  drive.innerHTML = '<p></p><div class="bar"><div></div></div><p class="muted"></p>';
  drive.firstChild.textContent = `כונן ${letter}: ${gb(total)} בסך הכול`;
  drive.querySelector('.bar > div').style.width = `${(used / total) * 100}%`;
  drive.lastChild.textContent = `בשימוש: ${gb(used)}, פנוי: ${gb(total - used)}`;
  document.getElementById('drives').append(drive);
}
document.getElementById('mixed').textContent = `מצב הדיסק: SSD מסוג NVMe, פנויים ${gb(85)} בכונן C (NTFS).`;

let checks = 0;
document.getElementById('again').addEventListener('click', () => {
  document.getElementById('checks').textContent = `נבדק שוב (${++checks})`;
});

requestAnimationFrame(() => requestAnimationFrame(() => window.__TAURI__.core.invoke('first_ui')));
