#!/usr/bin/env node
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
if(process.argv[2]==='grandchild') {
  fs.writeFileSync(path.join(process.cwd(),'grandchild.pid'),String(process.pid));
  setInterval(()=>{},1000);
} else {
  const child=spawn(process.execPath,[__filename,'grandchild'],{stdio:'ignore'});
  fs.writeFileSync(path.join(process.cwd(),'child.pid'),String(child.pid));
  process.stdout.write(JSON.stringify({type:'turn.started'})+'\n');
  setInterval(()=>{},1000);
}
