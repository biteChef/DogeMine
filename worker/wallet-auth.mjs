// Dogecoin signed-message verification (the "Sign message" feature of Dogecoin Core and other wallets).
// A wallet signs: double-SHA256( varint(25) + "Dogecoin Signed Message:\n" + varint(len) + message )
// as a 65-byte compact signature (base64). We recover the public key, hash it to an address and
// compare. No dependencies: secp256k1 public-key recovery and RIPEMD-160 are implemented below.
// Top-level names are prefixed with `wa` because scripts/build.mjs concatenates modules.

const waP=2n**256n-2n**32n-977n;
const waN=0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
const waG=[0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798n,0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8n,1n];
const waMod=(a,m=waP)=>{const r=a%m;return r<0n?r+m:r};
function waPow(b,e,m=waP){let r=1n;b=waMod(b,m);while(e>0n){if(e&1n)r=r*b%m;b=b*b%m;e>>=1n}return r}
const waInv=(a,m=waP)=>waPow(waMod(a,m),m-2n,m);
// Jacobian point arithmetic (a=0 curve); [x,y,z], z=0 is infinity
function waDouble([x,y,z]){
  if(z===0n||y===0n)return [0n,1n,0n];
  const s=waMod(4n*x*y*y),m=waMod(3n*x*x),x3=waMod(m*m-2n*s);
  return [x3,waMod(m*(s-x3)-8n*y*y*y*y),waMod(2n*y*z)];
}
function waAdd(p,q){
  if(p[2]===0n)return q;if(q[2]===0n)return p;
  const z1z1=p[2]*p[2]%waP,z2z2=q[2]*q[2]%waP;
  const u1=p[0]*z2z2%waP,u2=q[0]*z1z1%waP,s1=p[1]*q[2]%waP*z2z2%waP,s2=q[1]*p[2]%waP*z1z1%waP;
  if(u1===u2)return s1===s2?waDouble(p):[0n,1n,0n];
  const h=waMod(u2-u1),r=waMod(s2-s1),h2=h*h%waP,h3=h2*h%waP,v=u1*h2%waP,x3=waMod(r*r-h3-2n*v);
  return [x3,waMod(r*(v-x3)-s1*h3),p[2]*q[2]%waP*h%waP];
}
function waMul(k,p){let r=[0n,1n,0n];for(let i=BigInt(k.toString(2).length)-1n;i>=0n;i--){r=waDouble(r);if((k>>i)&1n)r=waAdd(r,p)}return r}
function waAffine([x,y,z]){if(z===0n)return null;const zi=waInv(z),zi2=zi*zi%waP;return [x*zi2%waP,y*zi2%waP*zi%waP]}
const waHex=b=>[...b].map(x=>x.toString(16).padStart(2,'0')).join('');
const waBig=b=>BigInt('0x'+(waHex(b)||'0'));
const waBytes=(n,len=32)=>Uint8Array.from(n.toString(16).padStart(len*2,'0').match(/../g),h=>parseInt(h,16));

// Recover the public key (compressed or not, as the signature says) from a compact signature.
export function waRecover(hash,sig){
  if(sig.length!==65)return null;
  const header=sig[0];if(header<27||header>34)return null;
  const recid=(header-27)&3,compressed=header>=31;
  const r=waBig(sig.slice(1,33)),s=waBig(sig.slice(33,65));
  if(r<=0n||r>=waN||s<=0n||s>=waN)return null;
  const x=r+BigInt(recid>>1)*waN;if(x>=waP)return null;
  const alpha=waMod(x*x*x+7n);let y=waPow(alpha,(waP+1n)/4n);
  if(y*y%waP!==alpha)return null;
  if((y&1n)!==BigInt(recid&1))y=waP-y;
  const e=waMod(waBig(hash),waN),ri=waInv(r,waN);
  const q=waAffine(waAdd(waMul(waMod(-e*ri,waN),waG),waMul(s*ri%waN,[x,y,1n])));
  if(!q)return null;
  return compressed?Uint8Array.from([q[1]&1n?3:2,...waBytes(q[0])]):Uint8Array.from([4,...waBytes(q[0]),...waBytes(q[1])]);
}

// RIPEMD-160
export function waRipemd160(msg){
  const rl=[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,7,4,13,1,10,6,15,3,12,0,9,5,2,14,11,8,3,10,14,4,9,15,8,1,2,7,0,6,13,11,5,12,1,9,11,10,0,8,12,4,13,3,7,15,14,5,6,2,4,0,5,9,7,12,2,10,14,1,3,8,11,6,15,13];
  const rr=[5,14,7,0,9,2,11,4,13,6,15,8,1,10,3,12,6,11,3,7,0,13,5,10,14,15,8,12,4,9,1,2,15,5,1,3,7,14,6,9,11,8,12,2,10,0,4,13,8,6,4,1,3,11,15,0,5,12,2,13,9,7,10,14,12,15,10,4,1,5,8,7,6,2,13,14,0,3,9,11];
  const sl=[11,14,15,12,5,8,7,9,11,13,14,15,6,7,9,8,7,6,8,13,11,9,7,15,7,12,15,9,11,7,13,12,11,13,6,7,14,9,13,15,14,8,13,6,5,12,7,5,11,12,14,15,14,15,9,8,9,14,5,6,8,6,5,12,9,15,5,11,6,8,13,12,5,12,13,14,11,8,5,6];
  const sr=[8,9,9,11,13,15,15,5,7,7,8,11,14,14,12,6,9,13,15,7,12,8,9,11,7,7,12,7,6,15,13,11,9,7,15,11,8,6,6,14,12,13,5,14,13,13,7,5,15,5,8,11,14,14,6,14,6,9,12,9,12,5,15,8,8,5,12,9,12,5,14,6,8,13,6,5,15,13,11,11];
  const kl=[0,0x5a827999,0x6ed9eba1,0x8f1bbcdc,0xa953fd4e],kr=[0x50a28be6,0x5c4dd124,0x6d703ef3,0x7a6d76e9,0];
  const f=(j,x,y,z)=>j<16?x^y^z:j<32?(x&y)|(~x&z):j<48?(x|~y)^z:j<64?(x&z)|(y&~z):x^(y|~z);
  const rot=(x,n)=>(x<<n)|(x>>>(32-n));
  const len=msg.length,padded=new Uint8Array(((len+8)>>6)+1<<6);padded.set(msg);padded[len]=0x80;
  const bits=len*8,view=new DataView(padded.buffer);view.setUint32(padded.length-8,bits>>>0,true);view.setUint32(padded.length-4,Math.floor(bits/2**32),true);
  let h=[0x67452301,0xefcdab89,0x98badcfe,0x10325476,0xc3d2e1f0];
  for(let off=0;off<padded.length;off+=64){
    const w=[];for(let i=0;i<16;i++)w.push(view.getUint32(off+i*4,true));
    let [al,bl,cl,dl,el]=h,[ar,br,cr,dr,er]=h;
    for(let j=0;j<80;j++){
      let t=(rot((al+f(j,bl,cl,dl)+w[rl[j]]+kl[j>>4])|0,sl[j])+el)|0;al=el;el=dl;dl=rot(cl,10);cl=bl;bl=t;
      t=(rot((ar+f(79-j,br,cr,dr)+w[rr[j]]+kr[j>>4])|0,sr[j])+er)|0;ar=er;er=dr;dr=rot(cr,10);cr=br;br=t;
    }
    const t=(h[1]+cl+dr)|0;h[1]=(h[2]+dl+er)|0;h[2]=(h[3]+el+ar)|0;h[3]=(h[4]+al+br)|0;h[4]=(h[0]+bl+cr)|0;h[0]=t;
  }
  const out=new Uint8Array(20),ov=new DataView(out.buffer);h.forEach((v,i)=>ov.setUint32(i*4,v>>>0,true));return out;
}

const waAlphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const waSha=async b=>new Uint8Array(await crypto.subtle.digest('SHA-256',b));
// Base58Check-decode a Dogecoin P2PKH address (version 0x1e, starts with D). Returns the 20-byte key hash or null.
export async function waAddressHash(address){
  if(typeof address!=='string'||address.length!==34||address[0]!=='D')return null;
  let n=0n;for(const ch of address){const d=waAlphabet.indexOf(ch);if(d<0)return null;n=n*58n+BigInt(d)}
  const b=new Uint8Array(25);for(let i=24;i>=0;i--){b[i]=Number(n&255n);n>>=8n}
  if(n||b[0]!==0x1e)return null;
  const check=await waSha(await waSha(b.slice(0,21)));
  return b.slice(21).every((v,i)=>v===check[i])?b.slice(1,21):null;
}
const waVarint=n=>n<253?[n]:[253,n&255,n>>8];
export async function waMessageHash(message){
  const magic=new TextEncoder().encode('Dogecoin Signed Message:\n'),msg=new TextEncoder().encode(message);
  return waSha(await waSha(Uint8Array.from([...waVarint(magic.length),...magic,...waVarint(msg.length),...msg])));
}
// True when `signature` (base64) is `address` signing `message`.
export async function verifyDogeSignature(address,message,signature){
  const keyHash=await waAddressHash(address);if(!keyHash)return false;
  let sig;try{sig=Uint8Array.from(atob(String(signature).trim()),c=>c.charCodeAt(0))}catch{return false}
  const pub=waRecover(await waMessageHash(message),sig);if(!pub)return false;
  const got=waRipemd160(await waSha(pub));
  return got.every((v,i)=>v===keyHash[i]);
}
