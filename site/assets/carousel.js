
const track=document.querySelector('.track');
const slides=document.querySelectorAll('.slide');
let index=0;

function update(){
  track.style.transform=`translateX(-${index*100}%)`;
}
document.querySelector('.next').onclick=()=>{
  index=(index+1)%slides.length;
  update();
};
document.querySelector('.prev').onclick=()=>{
  index=(index-1+slides.length)%slides.length;
  update();
};
