import path from 'node:path';
export function currentChromeConfig(enabled=process.env.WORKBENCH_CURRENT_CHROME==='1'){
  return enabled?{current_chrome:{command:process.execPath,args:[path.join(import.meta.dirname,'current-chrome-mcp.mjs')]}}:{};
}
export function currentChromeCodexArgs(enabled=process.env.WORKBENCH_CURRENT_CHROME==='1'){
  const config=currentChromeConfig(enabled).current_chrome;if(!config)return [];
  return ['-c',`mcp_servers.current_chrome.command=${JSON.stringify(config.command)}`,'-c',`mcp_servers.current_chrome.args=${JSON.stringify(config.args)}`];
}
