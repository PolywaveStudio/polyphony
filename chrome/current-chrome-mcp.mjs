// Existing visible Chrome only. No launch/profile/cookie-copy fallback.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {requireProxyEnv,checkLocalListener} from '../restricted-launch.mjs';

export function upstreamConfig(){
  const root=path.join(import.meta.dirname,'node_modules/chrome-devtools-mcp');
  const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
  if(pkg.version!=='1.14.0')throw Error('Chrome连接器版本发生变化，请先复核');
  const bin=path.resolve(root,pkg.bin['chrome-devtools-mcp']);
  if(!bin.startsWith(root+path.sep)||!fs.existsSync(bin))throw Error('连接器入口不在已安装包内');
  return {command:process.execPath,args:[bin,'--autoConnect','--no-usage-statistics','--no-performance-crux','--no-category-network','--no-category-memory','--no-category-performance']};
}
export async function gateMessage(message,probe=checkLocalListener){
  if(message.method!=='tools/call')return null;
  if(await probe())return null;
  return {jsonrpc:'2.0',id:message.id,result:{isError:true,content:[{type:'text',text:'本机代理（POLYPHONY_PROXY）不可用；本次浏览器操作未发送。请恢复代理后手动继续。'}]}};
}
async function run(){
  const env=await requireProxyEnv(),config=upstreamConfig();
  const child=spawn(config.command,config.args,{env,stdio:['pipe','pipe','pipe']});
  const requests=new Set();let ended=false;
  const output=m=>process.stdout.write(JSON.stringify(m)+'\n');
  child.stdout.pipe(process.stdout);
  // Never write request bodies, page content, account state or cookies to logs.
  child.stderr.on('data',()=>{});
  child.on('error',()=>finish('当前Chrome连接器未能启动'));
  child.on('close',code=>{if(!ended)finish('当前Chrome连接器已退出：'+code)});
  function finish(reason){
    if(ended)return;ended=true;
    for(const id of requests)output({jsonrpc:'2.0',id,error:{code:-32000,message:reason}});
    requests.clear();child.kill('SIGTERM');process.exitCode=1;
  }
  const replies=readline.createInterface({input:child.stdout});
  replies.on('line',line=>{try{const m=JSON.parse(line);if(m.id!=null&&!m.method)requests.delete(m.id)}catch{}});
  const input=readline.createInterface({input:process.stdin});
  input.on('line',line=>{void(async()=>{
    let m;try{m=JSON.parse(line)}catch{return}
    if(m.id!=null)requests.add(m.id);
    const denied=await gateMessage(m);
    if(denied){requests.delete(m.id);output(denied);return}
    if(ended){if(m.id!=null)output({jsonrpc:'2.0',id:m.id,error:{code:-32000,message:'连接器已关闭'}});return}
    child.stdin.write(line+'\n');
  })().catch(()=>finish('代理检查失败，操作未发送'))});
  input.on('close',()=>{ended=true;child.stdin.end();setTimeout(()=>child.kill('SIGTERM'),500).unref()});
  for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>{ended=true;child.kill(s);input.close()});
}
if(process.argv[1]===import.meta.filename)run().catch(()=>{console.error('当前Chrome连接器启动受阻；未回退到其他浏览器。');process.exitCode=1});
