import type { PcmWriter } from "../../local/opfs";
import { resampleTo16k } from "./resample";

export interface DecodeResult {
  format: string;
  durationSec: number;
  declaredDurationSec: number | null;
  sourceSampleRate: number;
  sourceChannels: number;
  decodeErrors: number;
}

export class PcmSink {
  constructor(
    private writer: PcmWriter,
    private onProgress?: (frac: number) => void
  ) {}

  get frames(): number {
    return this.writer.frames;
  }

  get durationSec(): number {
    return this.writer.frames / 16000;
  }

  async push(channels: Float32Array[], sampleRate: number): Promise<void> {
    if (!channels.length || !channels[0]?.length) return;
    const mono = await resampleTo16k(channels, sampleRate);
    if (mono.length) await this.writer.write(mono);
  }

  async close(): Promise<void> {
    await this.writer.close();
  }

  progress(frac: number): void {
    this.onProgress?.(Math.max(0, Math.min(1, frac)));
  }
}
