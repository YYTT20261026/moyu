import http from 'node:http';
import { open } from 'node:fs/promises';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const port=Number(process.env.PORT)||5173;
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.mp4':'video/mp4'};
const server=http.createServer(async(req,res)=>{try{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  const name=pathname==='/'?'index.html':pathname.replace(/^\/+/, '');
  const file=path.resolve(root,name);
  if(!file.startsWith(root)||name.split('/').some(p=>p.startsWith('.'))){res.writeHead(403);res.end('Forbidden');return;}
  const info=await stat(file);
  if(!info.isFile())throw Error();
  const type=types[path.extname(file)]||'application/octet-stream';
  // Browsers fetch video in byte ranges. Without 206/Content-Range the Dragon Gate clip stops at
  // the metadata frame and the painted waterfall looks frozen.
  const range=req.headers.range&&/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  const base={'Content-Type':type,'Cache-Control':'no-cache','Accept-Ranges':'bytes'};
  if(range){
    const start=range[1]?Number(range[1]):0;
    const end=range[2]?Math.min(Number(range[2]),info.size-1):info.size-1;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start>end||start>=info.size){res.writeHead(416,{...base,'Content-Range':`bytes */${info.size}`});res.end();return;}
    const handle=await open(file,'r');
    try{
      const buf=Buffer.allocUnsafe(end-start+1);
      const {bytesRead}=await handle.read(buf,0,buf.length,start);
      res.writeHead(206,{...base,'Content-Range':`bytes ${start}-${end}/${info.size}`,'Content-Length':bytesRead});
      res.end(buf.subarray(0,bytesRead));
    }finally{await handle.close();}
    return;
  }
  const handle=await open(file,'r');
  try{
    res.writeHead(200,{...base,'Content-Length':info.size});
    let position=0;
    while(position<info.size){
      const size=Math.min(64*1024,info.size-position),buf=Buffer.allocUnsafe(size);
      const {bytesRead}=await handle.read(buf,0,size,position);
      if(!bytesRead)break;
      if(!res.write(buf.subarray(0,bytesRead)))await new Promise(done=>res.once('drain',done));
      position+=bytesRead;
    }
    res.end();
  }finally{await handle.close();}
}catch(e){if(res.headersSent)res.destroy();else{res.writeHead(404);res.end('Not found');}}});
server.listen(port,'127.0.0.1',()=>console.log(`MoYu → http://localhost:${port}`));
