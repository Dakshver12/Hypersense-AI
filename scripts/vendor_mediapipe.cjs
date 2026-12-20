// Copy the MediaPipe Tasks Vision runtime from node_modules into static/vendor so the
// browser can load it from /static (no CDN dependency, same origin). Run via `npm run vendor`
// locally; the Vercel build runs it automatically from build_frontend.cjs.
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const source=path.join(root,'node_modules/@mediapipe/tasks-vision');
const target=path.join(root,'static/vendor/mediapipe');
function vendor(){
 if(!fs.existsSync(path.join(source,'vision_bundle.mjs')))throw Error('Run npm install first: @mediapipe/tasks-vision is missing.');
 fs.rmSync(target,{recursive:true,force:true});
 fs.mkdirSync(target,{recursive:true});
 fs.copyFileSync(path.join(source,'vision_bundle.mjs'),path.join(target,'vision_bundle.mjs'));
 fs.cpSync(path.join(source,'wasm'),path.join(target,'wasm'),{recursive:true});
 for(const name of ['LICENSE','README.md']){
  const file=path.join(source,name);
  if(fs.existsSync(file))fs.copyFileSync(file,path.join(target,name));
 }
 console.log('Vendored MediaPipe Tasks Vision into static/vendor/mediapipe');
}
if(require.main===module)vendor();
module.exports={vendor};
