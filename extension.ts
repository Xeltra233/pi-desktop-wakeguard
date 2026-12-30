import { setTimeout as delay } from 'node:timers/promises';
import { classifyFailure, deriveProbeUrl, probeApi } from './probe.ts';
const endpoint = model => {
  const path = deriveProbeUrl(model).url;
  if (!path) return;
  const url = new URL(path);
  if (url.username || url.password) return;
  return url.href;
};
export default function wakeguard(pi) {
  let wake=false, pending, last;
  function cancel() { pending?.abort(); pending=last=undefined; }
  const status=ctx=>ctx.ui.setStatus('wakeguard', wake?'WakeGuard':undefined);
  pi.registerCommand('wakeguard', {
    description:'连接故障时检查当前服务可用性：on | off | status | probe',
    async handler(args,ctx) {
      const arg=args.trim() || (wake?'off':'on');
      if (arg === 'off') { cancel(); wake=false; }
      else if (arg === 'on' || arg === 'probe') {
        const url=endpoint(ctx.model);
        if (!url) return ctx.ui.notify('当前模型没有可用的直连地址。','warning');
        if (!await ctx.ui.confirm('允许检查当前模型服务？',`向 ${new URL(url).origin} 的模型列表发出不带认证的 GET 请求。`)) return;
        if (arg==='probe') {
          const result=await probeApi({url,timeoutMs:4000,signal:ctx.signal});
          return ctx.ui.notify(result.kind==='reachable'?'服务已响应':'未确认服务可用',result.kind==='reachable'?'info':'warning');
        }
        wake=true;
      } else if (arg!=='status') return ctx.ui.notify('用法：/wakeguard on、off、status 或 probe。','warning');
      status(ctx);
      ctx.ui.notify(wake?'WakeGuard 已开启，连接故障时探测。':'WakeGuard 已关闭','info');
    }
  });
  pi.on('session_shutdown',cancel);
  pi.on('before_agent_start',cancel);
  pi.on('turn_end',({message}) => { last=message; });
  pi.on('agent_settled',async (_,ctx) => {
    const msg=last;
    last=undefined;
    if (!wake || pending || msg?.role!=='assistant' || msg.stopReason!=='error' ||
        classifyFailure({errorMessage:msg.errorMessage})!=='outage') return;
    const url=endpoint(ctx.model);
    if (!url) return ctx.ui.notify('无法确定探测地址。','warning');
    const ticket=new AbortController();
    pending=ticket;
    const signal=AbortSignal.any([ctx.signal,ticket.signal]);
    try {
      for (let i=0;i<3;i++) {
        if (i) await delay(2000,undefined,{signal});
        const result=await probeApi({url,timeoutMs:3500,signal});
        if (signal.aborted) return;
        if (result.kind==='reachable') return ctx.ui.notify('模型服务已响应。','info');
      }
      ctx.ui.notify('三次检查均未确认服务恢复。','warning');
    } catch (err) {
      if (!signal.aborted) throw err;
    } finally { if (pending===ticket) pending=undefined; }
  });
}
