import { Transform, type TransformCallback } from 'node:stream';

export const MAX_COWORK_FRAME_BYTES = 64 * 1024;

/** Bound each newline-delimited MCP message before the SDK buffers/parses it. */
export class CoworkFrameLimit extends Transform {
  private frameBytes = 0;
  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    let start = 0;
    for (let index = 0; index < chunk.length; index++) {
      if (chunk[index] !== 10) continue;
      this.frameBytes += index - start;
      if (this.frameBytes > MAX_COWORK_FRAME_BYTES) return done(new Error('MCP frame too large.'));
      this.frameBytes = 0;
      start = index + 1;
    }
    this.frameBytes += chunk.length - start;
    if (this.frameBytes > MAX_COWORK_FRAME_BYTES) return done(new Error('MCP frame too large.'));
    done(null, chunk);
  }
  override _flush(done: TransformCallback): void {
    done(this.frameBytes ? new Error('Incomplete MCP frame.') : undefined);
  }
}
