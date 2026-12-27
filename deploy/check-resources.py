#!/usr/bin/env python3
"""Read-only host/resource audit; never emit container environments."""
import json,subprocess,re
from pathlib import Path
MiB=1048576
caps={'behance_api':1536,'behance_postgres':384,'behance_redis':128,'behance_prisma_studio':192,'behance_prisma_studio_proxy':32,'messenger_client_secure':768,'messenger_postgres':192}
background={'behance_prisma_studio','behance_prisma_studio_proxy','messenger_client_secure'}


def scanner_pids(host_config, group):
    """Report PID pressure separately from memory and queue health."""
    issues = []
    init = host_config.get('Init') is True
    if not init:
        issues.append('behance_api: missing init for Chromium children')
    current = int((group / 'pids.current').read_text())
    maximum = (group / 'pids.max').read_text().strip()
    limit = None if maximum == 'max' else int(maximum)
    events = dict(line.split() for line in (group / 'pids.events').read_text().splitlines())
    if limit is None:
        issues.append('behance_api: no PID limit')
    elif current * 100 >= limit * 70:
        issues.append(f'behance_api: high PID usage ({current}/{limit})')
    return {'init': init, 'current': current, 'limit': limit,
            'limitHits': int(events['max'])}, issues


def collect():
 issues=[];containers=[];scanner=None
 mem={k:int(v.split()[0]) for k,v in (l.split(':',1) for l in Path('/proc/meminfo').read_text().splitlines())}
 ids=subprocess.check_output(['docker','ps','-q'],text=True,timeout=10).split()
 raw=json.loads(subprocess.check_output(['docker','inspect',*ids],text=True,timeout=10)) if ids else []
 foreground=0
 for d in raw:
  name=d['Name'].lstrip('/');h=d['HostConfig'];memory=h.get('Memory',0);parent=h.get('CgroupParent','')
  in_background=parent=='background.slice' or parent.startswith('background-')
  if not memory:issues.append(name+': no hard memory limit')
  if name in caps and memory>caps[name]*MiB:issues.append(name+': memory cap exceeds budget')
  if name in background and not in_background:issues.append(name+': outside background memory pool')
  if memory and (h.get('MemorySwap',0)<=0 or h['MemorySwap']>memory+256*MiB):issues.append(name+': unbounded or excessive swap allowance')
  if name not in caps and not in_background:issues.append(name+': unmanaged container outside background pool')
  actual_swap=None
  try:
   cg=next(line.split('::',1)[1] for line in Path('/proc/'+str(d['State']['Pid'])+'/cgroup').read_text().splitlines() if line.startswith('0::'))
   actual_root=Path('/sys/fs/cgroup')/cg.lstrip('/')
   if name=='behance_api':
    scanner, warnings=scanner_pids(h,actual_root)
    issues.extend(warnings)
   actual_memory=(actual_root/'memory.max').read_text().strip()
   swap_text=(actual_root/'memory.swap.max').read_text().strip()
   actual_swap=None if swap_text=='max' else int(swap_text)
   expected_swap=max(0,h.get('MemorySwap',0)-memory)
   if actual_memory=='max' or int(actual_memory)!=memory:issues.append(name+': kernel RAM limit mismatch')
   if actual_swap is None or actual_swap>expected_swap:issues.append(name+': kernel swap limit is not enforced')
  except (FileNotFoundError,ProcessLookupError):
   if name in caps:issues.append(name+': running cgroup unavailable')
  if not in_background:foreground+=memory
  if d['State'].get('OOMKilled'):issues.append(name+': latest exit was OOM-killed')
  containers.append({'name':name,'limitMiB':memory//MiB,'swapTotalMiB':h.get('MemorySwap',0)//MiB,'actualSwapMiB':actual_swap//MiB if actual_swap is not None else None,'reservationMiB':h.get('MemoryReservation',0)//MiB,'parent':parent,'restarts':d.get('RestartCount',0),'oomKilled':d['State'].get('OOMKilled',False)})
 missing=set(caps)-{x['name'] for x in containers}
 issues.extend(name+': required container not running' for name in sorted(missing))
 pool=Path('/sys/fs/cgroup/background.slice');pool_max=None;pool_events={}
 if pool.exists():
  text=(pool/'memory.max').read_text().strip();pool_max=int(text) if text!='max' else 0
  if pool_max!=896*MiB:issues.append('background pool: wrong or missing hard limit')
  pool_events=dict((k,int(v)) for k,v in (line.split() for line in (pool/'memory.events.local').read_text().splitlines()))
 else:issues.append('background pool: cgroup missing')
 budget=foreground+(pool_max or 0)
 if budget>mem['MemTotal']*1024-640*MiB:issues.append('container budgets leave less than 640 MiB for host')
 if mem['MemAvailable']<384*1024:issues.append('host: less than 384 MiB available')
 pressure=Path('/proc/pressure/memory').read_text().strip()
 match=re.search(r'full avg10=([0-9.]+) avg60=([0-9.]+)',pressure)
 if match and float(match[2])>10:issues.append('host: sustained memory pressure')
 incidents=[]
 try:
  journal=subprocess.run(['journalctl','--since','-70min','--no-pager','-o','json','_TRANSPORT=kernel','--grep=oom-kill:'],capture_output=True,text=True,timeout=5)
  for line in journal.stdout.splitlines():
   record=json.loads(line);message=record.get('MESSAGE','')
   if 'background-memorycheck.slice' in message:continue
   stamp=record.get('__REALTIME_TIMESTAMP')
   if stamp:incidents.append({'id':'memory-oom:'+stamp,'name':'MEMORY_OOM','timestampMicros':stamp,'scope':'host' if 'global_oom' in message else 'container-cgroup'})
 except (OSError,ValueError,subprocess.SubprocessError):pass
 return {'passed':not issues,'scannerPids':scanner,'recentMemoryIncidents':incidents,'issues':sorted(issues),'host':{'totalMiB':mem['MemTotal']//1024,'availableMiB':mem['MemAvailable']//1024,'swapUsedMiB':(mem['SwapTotal']-mem['SwapFree'])//1024,'budgetMiB':budget//MiB,'reservedForHostMiB':(mem['MemTotal']*1024-budget)//MiB,'pressure':pressure},'background':{'limitMiB':(pool_max or 0)//MiB,'events':pool_events},'containers':containers}
if __name__=='__main__':
 try:
  result=collect();print(json.dumps(result));raise SystemExit(0 if result['passed'] else 1)
 except (OSError,ValueError,subprocess.SubprocessError):
  print(json.dumps({'passed':False,'issues':['Resource audit unavailable']}));raise SystemExit(2)
