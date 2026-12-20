// User-authorized TUN mode for existing-Chrome sessions. Preserve file policy;
// never treat a mere environment variable as the proxy availability check.
import {requireProxyEnv,prepareRestrictedLaunch} from '../restricted-launch.mjs';
export async function prepareCurrentChromeLaunch(command,args,{env,probe,writable,callbackPort}={}){
  if(process.env.WORKBENCH_CURRENT_CHROME!=='1')return prepareRestrictedLaunch(command,args,{env,probe,writable,callbackPort});
  const childEnv=await requireProxyEnv({env,probe});
  if(!writable)return {command,args,env:childEnv};
  if(!Array.isArray(writable)||!writable.length||writable.some(p=>typeof p!=='string'||!p.startsWith('/')))throw Error('无效的文件写入范围');
  const profile=`(version 1)\n(allow default)\n(deny file-write*)\n(allow file-write* (subpath "/dev") ${writable.map(p=>`(subpath ${JSON.stringify(p)})`).join(' ')})`;
  return {command:'/usr/bin/sandbox-exec',args:['-p',profile,command,...args],env:childEnv};
}
