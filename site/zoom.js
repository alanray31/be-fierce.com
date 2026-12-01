
const overlay=document.getElementById('zoomOverlay');
const zoomImg=document.getElementById('zoomImg');
document.querySelectorAll('.zoomable').forEach(img=>{
  img.onclick=()=>{
    overlay.style.display='flex';
    zoomImg.src=img.src;
  };
});
document.getElementById('zoomClose').onclick=()=>overlay.style.display='none';
overlay.onclick=()=>overlay.style.display='none';
