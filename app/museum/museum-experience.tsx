"use client";
import { useEffect, useRef, useState } from "react";
import "./museum.css";
import { museumCollections } from "./museum-collections";

type Vec=[number,number,number];
type Part={p:number[],n:number[],c:number[],i:number[],m:number[]};
const I=()=>[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
function mul(a:number[],b:number[]){const o=Array(16).fill(0);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)o[c*4+r]+=a[k*4+r]*b[c*4+k];return o;}
function T(x:number,y:number,z:number){const m=I();m[12]=x;m[13]=y;m[14]=z;return m;}
function S(x:number,y:number,z:number){const m=I();m[0]=x;m[5]=y;m[10]=z;return m;}
function RX(a:number){const m=I(),c=Math.cos(a),s=Math.sin(a);m[5]=c;m[6]=s;m[9]=-s;m[10]=c;return m;}
function perspective(f:number,a:number,n:number,z:number){const t=1/Math.tan(f/2),m=Array(16).fill(0);m[0]=t/a;m[5]=t;m[10]=(z+n)/(n-z);m[11]=-1;m[14]=2*z*n/(n-z);return m;}
function view(eye:Vec,target:Vec){const norm=(v:Vec):Vec=>{const l=Math.hypot(...v)||1;return [v[0]/l,v[1]/l,v[2]/l]},sub=(a:Vec,b:Vec):Vec=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]],cross=(a:Vec,b:Vec):Vec=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];const z=norm(sub(eye,target)),x=norm(cross([0,1,0],z)),y=cross(z,x);return [x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-x[0]*eye[0]-x[1]*eye[1]-x[2]*eye[2],-y[0]*eye[0]-y[1]*eye[1]-y[2]*eye[2],-z[0]*eye[0]-z[1]*eye[1]-z[2]*eye[2],1];}
function shape(kind:"box"|"sphere"|"cylinder"|"cone"|"ring",color:Vec):Part{
 const p:number[]=[],n:number[]=[],c:number[]=[],i:number[]=[];const put=(v:Vec,no:Vec)=>{p.push(...v);n.push(...no);c.push(...color);};
 if(kind==="box"){const f:Vec[][]=[[[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1],[0,0,1]],[[1,-1,-1],[-1,-1,-1],[-1,1,-1],[1,1,-1],[0,0,-1]],[[-1,-1,-1],[-1,-1,1],[-1,1,1],[-1,1,-1],[-1,0,0]],[[1,-1,1],[1,-1,-1],[1,1,-1],[1,1,1],[1,0,0]],[[-1,1,1],[1,1,1],[1,1,-1],[-1,1,-1],[0,1,0]],[[-1,-1,-1],[1,-1,-1],[1,-1,1],[-1,-1,1],[0,-1,0]]];for(const q of f){const b=p.length/3;for(let k=0;k<4;k++)put(q[k],q[4]);i.push(b,b+1,b+2,b,b+2,b+3);}}
 else {const rows=kind==="sphere"?22:kind==="ring"?12:1,cols=kind==="sphere"?36:kind==="ring"?48:28;for(let r=0;r<=rows;r++){const v=r/rows*Math.PI;for(let j=0;j<=cols;j++){const a=j/cols*Math.PI*2;let x:number,y:number,z:number,nx:number,ny:number,nz:number;if(kind==="sphere"){x=Math.sin(v)*Math.cos(a);y=Math.cos(v);z=Math.sin(v)*Math.sin(a);nx=x;ny=y;nz=z;}else if(kind==="ring"){const rr=.82+.18*Math.cos(v);x=rr*Math.cos(a);y=.12*Math.sin(v);z=rr*Math.sin(a);nx=Math.cos(v)*Math.cos(a);ny=Math.sin(v);nz=Math.cos(v)*Math.sin(a);}else{const rr=kind==="cone"?1-r/rows:1;x=rr*Math.cos(a);y=-1+2*r/rows;z=rr*Math.sin(a);nx=Math.cos(a);ny=kind==="cone"?.6:0;nz=Math.sin(a);}put([x,y,z],[nx,ny,nz]);if(r<rows&&j<cols){const b=r*(cols+1)+j;if(kind==="sphere"||kind==="ring")i.push(b,b+1,b+cols+1,b+1,b+cols+2,b+cols+1);else i.push(b,b+cols+1,b+1,b+1,b+cols+1,b+cols+2);}}}}
 return {p,n,c,i,m:I()};
}
function scene(){const a:Part[]=[];const add=(k:Parameters<typeof shape>[0],pos:Vec,size:Vec,col:Vec,rot=0)=>{const q=shape(k,col);const r=I();r[0]=Math.cos(rot);r[2]=-Math.sin(rot);r[8]=Math.sin(rot);r[10]=Math.cos(rot);q.m=mul(T(...pos),mul(r,S(...size)));a.push(q);return q;};
 const gold:Vec=[.82,.63,.38],silver:Vec=[.62,.73,.84],blue:Vec=[.12,.38,.68],glass:Vec=[.12,.58,.83],dark:Vec=[.04,.09,.17];
 add("box",[0,-.45,0],[16,.35,13],[.18,.25,.36]);add("cylinder",[0,-.16,0],[8.5,.12,8.5],[.34,.41,.53]);add("ring",[0,.02,0],[8,.1,8],[.58,.72,.86]);add("ring",[0,.05,0],[5.8,.07,5.8],glass);
 add("cylinder",[0,.1,0],[3.7,.18,3.7],[.25,.35,.49]);add("ring",[0,.28,0],[3.4,.06,3.4],glass);
 const earth=shape("sphere",blue),colors:number[]=[];for(let j=0;j<earth.p.length;j+=3){const x=earth.p[j],y=earth.p[j+1],z=earth.p[j+2],land=Math.sin(x*10+z*7)*Math.cos(y*8)+Math.sin(z*14-y*3)*.4>.4;colors.push(land?.25:.025,land?.55:.25,land?.34:.62);}earth.c=colors;earth.m=mul(T(0,8,0),S(2.5,2.5,2.5));a.push(earth);const ring=add("ring",[0,8,0],[3.35,.09,3.35],silver);ring.m=mul(T(0,8,0),mul(RX(.8),S(3.35,.09,3.35)));
 add("ring",[0,8,0],[3.15,.07,3.15],glass,.5).m=mul(T(0,8,0),mul(RX(-.85),S(3.15,.07,3.15)));
 for(let j=0;j<12;j++){const t=j*Math.PI/6,x=Math.cos(t)*9.6,z=Math.sin(t)*8;add("cylinder",[x,3.15,z],[.2,3.45,.2],silver);add("cylinder",[x,6.7,z],[.36,.12,.36],gold);}
 add("ring",[0,6.7,0],[10,.16,8.4],silver);add("ring",[0,6.4,0],[9.7,.08,8.1],glass);
 add("box",[0,5.85,-7.8],[10,.15,.45],blue);add("box",[0,5.85,7.8],[10,.15,.45],blue);
 for(let x=-9;x<=9;x+=1.5){add("box",[x,6.2,-7.8],[.025,.35,.025],glass);add("box",[x,6.2,7.8],[.025,.35,.025],glass);}
 // suspended vintage aircraft
 add("box",[-5.7,7.2,-2.6],[1.8,.12,.24],silver,-.2);add("box",[-5.7,7.2,-2.6],[.28,.1,1.4],silver,-.2);add("box",[-7.1,7.25,-2.6],[.4,.06,.4],gold);add("cylinder",[-3.6,7.2,-2.6],[.04,.72,.04],silver,Math.PI/2);
 // shuttle and launch vehicle
 add("box",[6.7,7.45,-3],[.48,1.45,.4],silver,.1);add("cone",[6.7,9,-3],[.48,.36,.4],silver);add("box",[6.7,6.8,-3],[1.5,.08,.62],silver,.1);add("box",[8.1,7,-3],[.15,1.2,.15],[.9,.38,.12]);
 // fossil centerpiece: articulated spine, ribs, skull, limbs
 add("sphere",[0,2,0],[.48,.42,.52],gold);for(let j=0;j<8;j++){const x=-1.8+j*.46;add("cylinder",[x,2.25,0],[.09,.09,.14],gold);add("cylinder",[x,2.15,.42],[.035,.56,.035],gold,.3);add("cylinder",[x,2.15,-.42],[.035,.56,.035],gold,-.3);}
 add("sphere",[2,2.5,0],[.58,.38,.36],gold);add("box",[2.22,2.32,0],[.35,.06,.27],[.17,.12,.08]);for(let j=0;j<6;j++)add("cylinder",[-2.1-j*.34,1.95,0],[.06,.06,.07],gold,-.4);
 add("cylinder",[-.72,.95,.2],[.14,.72,.14],gold,-.2);add("cylinder",[.78,.95,-.2],[.14,.72,.14],gold,.2);add("cylinder",[-.7,.3,.2],[.48,.1,.12],gold);add("cylinder",[.8,.3,-.2],[.48,.1,.12],gold);
 // fossil skull and amethyst cluster
 add("sphere",[-10,1,1],[1.1,.65,.7],[.65,.55,.4]);add("box",[-10,.75,1.6],[.8,.1,.12],gold);
 add("sphere",[10,1.15,1],[1.1,.95,.85],[.16,.07,.34]);for(let j=0;j<12;j++){const t=j*2.4,x=10+Math.cos(t)*.7,z=1+Math.sin(t)*.55,h=.7+(j%4)*.38;add("cone",[x,.9+h/2,z],[.16,h/2,.16],j%2?[.46,.27,.86]:[.7,.48,.98],t);}
 // aquarium
 add("box",[5.8,2.2,5.9],[3,.0+1.4,.16],[.035,.3,.53]);for(let j=0;j<5;j++)add("sphere",[4.2+j*.7,2.2+(j%2)*.4,5.6],[.35,.13,.1],[.12,.7,.9],j*.3);
 for(let j=0;j<12;j++){const t=j*Math.PI/6,x=Math.cos(t)*11.5,z=Math.sin(t)*9.3;add("cylinder",[x,.35,z],[.28,.4,.28],[.13,.27,.18]);for(let k=0;k<3;k++)add("cone",[x+(k-1)*.16,.9,z],[.14,.5,.14],[.12,.38,.22],k);}
 for(let j=0;j<22;j++){const t=j*2.4,r=7+(j%4);add("sphere",[Math.cos(t)*r,10+(j%3),Math.sin(t)*r*.7],[.025,.025,.025],[.6,.82,1]);}
 return a;
}
const VSH='attribute vec3 p;attribute vec3 n;attribute vec3 c;uniform mat4 mvp;uniform mat4 model;varying vec3 N;varying vec3 C;varying vec3 W;void main(){vec4 w=model*vec4(p,1.0);W=w.xyz;N=normalize(mat3(model)*n);C=c;gl_Position=mvp*vec4(p,1.0);}';
const FSH='precision mediump float;varying vec3 N;varying vec3 C;varying vec3 W;void main(){vec3 l=normalize(vec3(-.5,.9,.6));float d=max(dot(normalize(N),l),0.0);float rim=pow(1.0-max(dot(normalize(N),normalize(vec3(0.0,3.0,14.0)-W)),0.0),2.0);gl_FragColor=vec4(C*(.38+.78*d)+vec3(.06,.2,.4)*rim*.45,1.0);}';
function compile(gl:WebGLRenderingContext,t:number,s:string){const q=gl.createShader(t)!;gl.shaderSource(q,s);gl.compileShader(q);if(!gl.getShaderParameter(q,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(q)||"Shader failed");return q;}

export function MuseumExperience(){
 const canvas=useRef<HTMLCanvasElement>(null);const [active,setActive]=useState("Start Exploring"),[info,setInfo]=useState("Welcome to the Axiom Universal Museum"),[tour,setTour]=useState(false),[textView,setTextView]=useState(false);
 useEffect(()=>{const el=canvas.current;if(!el)return;const gl=el.getContext("webgl",{antialias:true});if(!gl){setInfo("This device does not support WebGL.");return;}let program:WebGLProgram;try{program=gl.createProgram()!;gl.attachShader(program,compile(gl,gl.VERTEX_SHADER,VSH));gl.attachShader(program,compile(gl,gl.FRAGMENT_SHADER,FSH));gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program)||"3D renderer link failed");}catch(e){setInfo(e instanceof Error?e.message:"3D renderer unavailable");return;}
 gl.useProgram(program);gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);gl.clearColor(.008,.018,.05,1);
 const parts=scene().map(q=>{const b=(data:number[],target:number)=>{const v=gl.createBuffer()!;gl.bindBuffer(target,v);gl.bufferData(target,new Float32Array(data),gl.STATIC_DRAW);return v;};return {...q,pb:b(q.p,gl.ARRAY_BUFFER),nb:b(q.n,gl.ARRAY_BUFFER),cb:b(q.c,gl.ARRAY_BUFFER),ib:b(q.i,gl.ELEMENT_ARRAY_BUFFER)};});
 const attr=(s:string)=>gl.getAttribLocation(program,s),uni=(s:string)=>gl.getUniformLocation(program,s);let yaw=0,pitch=-.12,distance=24,drag=false,lx=0,ly=0,raf=0;
 const resize=()=>{const d=Math.min(devicePixelRatio||1,1.6),w=Math.max(1,Math.floor(el.clientWidth*d)),h=Math.max(1,Math.floor(el.clientHeight*d));if(el.width!==w||el.height!==h){el.width=w;el.height=h;gl.viewport(0,0,w,h);}};
 const draw=()=>{resize();gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);const eye:Vec=[Math.sin(yaw)*distance,8+Math.sin(pitch)*distance*.35,Math.cos(yaw)*distance],v=view(eye,[0,3,0]),pr=perspective(Math.PI/3,el.width/el.height,.1,100);for(const q of parts){gl.uniformMatrix4fv(uni("mvp"),false,new Float32Array(mul(pr,mul(v,q.m))));gl.uniformMatrix4fv(uni("model"),false,new Float32Array(q.m));for(const [name,key] of [["p","pb"],["n","nb"],["c","cb"]] as const){gl.bindBuffer(gl.ARRAY_BUFFER,(q as any)[key]);const at=attr(name);gl.enableVertexAttribArray(at);gl.vertexAttribPointer(at,3,gl.FLOAT,false,0,0);}gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,q.ib);gl.drawElements(gl.TRIANGLES,q.i.length,gl.UNSIGNED_SHORT,0);}};
 const schedule=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;draw();});};
 const down=(e:PointerEvent)=>{drag=true;lx=e.clientX;ly=e.clientY;el.setPointerCapture(e.pointerId);},move=(e:PointerEvent)=>{if(!drag)return;yaw-=(e.clientX-lx)*.006;pitch=Math.max(-.65,Math.min(.4,pitch+(e.clientY-ly)*.004));lx=e.clientX;ly=e.clientY;schedule();},up=()=>drag=false,wheel=(e:WheelEvent)=>{distance=Math.max(15,Math.min(36,distance+e.deltaY*.018));schedule();},key=(e:KeyboardEvent)=>{const step=.12;if(e.key==="ArrowLeft")yaw-=step;else if(e.key==="ArrowRight")yaw+=step;else if(e.key==="ArrowUp")pitch=Math.max(-.65,pitch-step);else if(e.key==="ArrowDown")pitch=Math.min(.4,pitch+step);else if(e.key==="+"||e.key==="=")distance=Math.max(15,distance-1);else if(e.key==="-")distance=Math.min(36,distance+1);else return;e.preventDefault();schedule();},onResize=()=>schedule();
 el.addEventListener("pointerdown",down);el.addEventListener("pointermove",move);el.addEventListener("pointerup",up);el.addEventListener("pointercancel",up);el.addEventListener("wheel",wheel,{passive:true});el.addEventListener("keydown",key);window.addEventListener("resize",onResize);schedule();
 return()=>{cancelAnimationFrame(raf);el.removeEventListener("pointerdown",down);el.removeEventListener("pointermove",move);el.removeEventListener("pointerup",up);el.removeEventListener("pointercancel",up);el.removeEventListener("wheel",wheel);el.removeEventListener("keydown",key);window.removeEventListener("resize",onResize);parts.forEach(q=>{gl.deleteBuffer(q.pb);gl.deleteBuffer(q.nb);gl.deleteBuffer(q.cb);gl.deleteBuffer(q.ib);});gl.deleteProgram(program);};
 },[]);
 const categories=museumCollections.map((collection)=>collection.name);
 const choose=(name:string)=>{setActive(name);setInfo(name+" collection area selected. Its dedicated galleries and exhibits are part of the museum build-out.");};
 return <main className="museum-shell"><canvas ref={canvas} className="museum-world" tabIndex={0} role="img" aria-label="Interactive 3D museum atrium. Use arrow keys to look around and plus or minus to zoom, or use pointer controls."/><div className="museum-shade"/>
 <header className="museum-brand"><b>✧</b><div><strong>AXIOM</strong><span>UNIVERSAL MUSEUM</span><small>Explore · Learn · Discover</small></div><button className="museum-text-view-trigger" aria-expanded={textView} aria-controls="museum-accessible-directory" onClick={()=>setTextView(!textView)}>ACCESSIBLE TEXT VIEW</button></header>
 <nav className="museum-categories" aria-label="Featured collection areas">{categories.slice(0,8).map((name,i)=><button key={name} onClick={()=>choose(name)} className={active===name?"selected":""}><i>{["♧","⚛","♜","✺","⚙","≋","✚","π","◇","⚗","✦"][i]}</i>{name}<em>›</em></button>)}</nav>
 <aside className="museum-welcome"><b className="guide-orb">A</b><div><strong>{info}</strong><small>Explore at your own pace, or follow a guided tour.</small></div></aside>
 <div className="museum-map"><strong>⌖　Museum Map</strong><div><i/><b/><em/><span/></div></div>
 <section className="museum-actions">{["Start Exploring","Guided Tours","Interactive Labs","Search Museum"].map((name,i)=><button key={name} className={active===name?"action-active":""} onClick={()=>{setActive(name);if(name==="Guided Tours"){setTour(!tour);setInfo("Atrium Discovery Tour · 8 stops");}else setInfo(name==="Start Exploring"?"You are exploring the central atrium. Drag to look around and scroll to zoom.":name==="Interactive Labs"?"Interactive laboratories are being prepared for the first exhibit release.":"Search museum collections and galleries.");}}><i>{["♙","◉","⚗","⌕"][i]}</i><strong>{name}</strong><small>{["Walk, Fly or Teleport","Expert-Led or Custom","Experiment & Learn","Find Anything"][i]}</small></button>)}</section>
 <aside className="museum-highlight"><strong>Museum Highlights</strong><div><b>✧</b><section><strong>Tyrannosaurus Rex</strong><small>Real Fossil · 3D Reconstruction</small><button onClick={()=>choose("Natural History")}>Explore Exhibit →</button></section></div></aside>
 <footer className="museum-controls"><span>DRAG TO LOOK</span><span>SCROLL TO ZOOM</span><button onClick={()=>{setInfo("Atrium overview restored.");setActive("Start Exploring");}}>RESET VIEW</button></footer>
 {textView&&<section id="museum-accessible-directory" className="museum-accessible-directory" aria-label="Accessible museum collection directory"><div className="museum-accessible-heading"><div><strong>Explore the museum</strong><p>Accessible text-first directory of collection areas. Browse the full subject scope without navigating the 3D scene. Dedicated galleries are being built in stages.</p></div><button onClick={()=>setTextView(false)} aria-label="Close accessible directory">Close</button></div><div className="museum-accessible-grid">{categories.map(name=><button key={name} onClick={()=>{choose(name);setTextView(false);}}><strong>{name}</strong><span>{museumCollections.find((collection)=>collection.name===name)?.description ?? "Collection information is being prepared."}</span><em>Planned collection area</em></button>)}</div></section>}
 {tour&&<aside className="tour-card"><strong>Atrium Discovery Tour</strong><p>Begin at the suspended Earth, continue to Natural History, then explore Aviation & Space and Gems & Minerals.</p><button onClick={()=>{setTour(false);setInfo("Guided tour started: The living planet.");}}>Begin tour</button></aside>}
 </main>;
}
