import { StringDecoder } from 'node:string_decoder';

export class JsonlFramer {
  private decoder = new StringDecoder('utf8');
  private pending = '';
  private total = 0;
  constructor(private onValue:(value:unknown)=>void, private onError:(reason:string)=>void,
    private maxLine=65536, private maxTotal=8*1024*1024) {}
  push(chunk:Buffer) {
    this.total += chunk.length;
    if (this.total > this.maxTotal) throw new Error('output_limit');
    this.pending += this.decoder.write(chunk);
    while (true) {
      const at=this.pending.indexOf('\n'); if (at<0) break;
      const line=this.pending.slice(0,at); this.pending=this.pending.slice(at+1); this.parse(line);
    }
    if (Buffer.byteLength(this.pending)>this.maxLine) throw new Error('line_limit');
  }
  end() { this.pending+=this.decoder.end(); if (this.pending.trim()) this.parse(this.pending); this.pending=''; }
  private parse(line:string) {
    if (Buffer.byteLength(line)>this.maxLine) { this.onError('line_limit'); return; }
    if (!line.trim()) return;
    try {this.onValue(JSON.parse(line));} catch {this.onError('malformed_json');}
  }
}
