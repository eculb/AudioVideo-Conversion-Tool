import type { FileData, FileFormat, FormatHandler } from "../FormatHandler.ts";

import { FFmpeg } from "@ffmpeg/ffmpeg";
import type { LogEvent } from "@ffmpeg/ffmpeg";

class FFmpegHandler implements FormatHandler {

  public name: string = "FFmpeg";
  public supportedFormats: FileFormat[] = [];
  public ready: boolean = false;

  #ffmpeg?: FFmpeg;

  #stdout: string = "";
  handleStdout (log: LogEvent) {
    this.#stdout += log.message + "\n";
  }
  clearStdout () {
    this.#stdout = "";
  }
  async getStdout (callback: () => void | Promise<void>) {
    if (!this.#ffmpeg) return "";
    this.clearStdout();
    this.#ffmpeg.on("log", this.handleStdout.bind(this));
    await callback();
    this.#ffmpeg.off("log", this.handleStdout.bind(this));
    return this.#stdout;
  }

  async loadFFmpeg () {
    if (!this.#ffmpeg) return;
    return await this.#ffmpeg.load({
      coreURL: "/wasm/ffmpeg-core.js"
    });
  }
  terminateFFmpeg () {
    if (!this.#ffmpeg) return;
    this.#ffmpeg.terminate();
  }
  async reloadFFmpeg () {
    if (!this.#ffmpeg) return;
    this.terminateFFmpeg();
    await this.loadFFmpeg();
  }
  /**
   * FFmpeg tends to run out of memory (?) with an "index out of bounds"
   * message sometimes. Other times it just stalls, irrespective of any timeout.
   *
   * This wrapper restarts FFmpeg when it crashes with that OOB error, and
   * forces a Promise-level timeout as a fallback for when it stalls.
   * @param args CLI arguments, same as in `FFmpeg.exec()`.
   * @param timeout Max execution time in milliseconds. `-1` for no timeout (default).
   * @param attempts Amount of times to attempt execution. Default is 1.
   */
  async execSafe (args: string[], timeout: number = -1, attempts: number = 1): Promise<void> {
    if (!this.#ffmpeg) throw "Handler not initialized.";
    try {
      if (timeout === -1) {
        await this.#ffmpeg.exec(args);
      } else {
        await Promise.race([
          this.#ffmpeg.exec(args, timeout),
          new Promise((_, reject) => setTimeout(reject, timeout))
        ]);
      }
    } catch (e) {
      if (!e || (
        typeof e === "string"
        && e.includes("out of bounds")
        && attempts > 1
      )) {
        await this.reloadFFmpeg();
        return await this.execSafe(args, timeout, attempts - 1);
      }
      console.error(e);
      throw e;
    }
  }

  async init () {

    this.#ffmpeg = new FFmpeg();
    await this.loadFFmpeg();

    // Hardcoded to only support the formats we need.
    // This replaces the original dynamic format-discovery approach, which
    // probed FFmpeg at startup for every supported muxer — much slower.
    this.supportedFormats = [
      // ── Video ──────────────────────────────────────────────────────────────
      {
        name: "MP4 Video",
        format: "mp4",
        extension: "mp4",
        mime: "video/mp4",
        from: true,
        to: true,
        internal: "mp4",
        category: "video",
        lossless: false
      },
      {
        name: "QuickTime Video",
        format: "mov",
        extension: "mov",
        mime: "video/quicktime",
        from: true,
        to: true,
        internal: "mov",
        category: "video",
        lossless: false
      },
      {
        name: "WebM Video",
        format: "webm",
        extension: "webm",
        mime: "video/webm",
        from: true,
        to: true,
        internal: "webm",
        category: "video",
        lossless: false
      },
      // ── Audio ──────────────────────────────────────────────────────────────
      {
        name: "MP3 Audio",
        format: "mp3",
        extension: "mp3",
        mime: "audio/mpeg",
        from: true,
        to: true,
        internal: "mp3",
        category: "audio",
        lossless: false
      },
      {
        name: "WAV Audio",
        format: "wav",
        extension: "wav",
        mime: "audio/wav",
        from: true,
        to: true,
        internal: "wav",
        category: "audio",
        lossless: true
      },
      {
        name: "FLAC Audio",
        format: "flac",
        extension: "flac",
        mime: "audio/flac",
        from: true,
        to: true,
        internal: "flac",
        category: "audio",
        lossless: true
      },
      {
        name: "M4A Audio",
        format: "m4a",
        extension: "m4a",
        mime: "audio/mp4",
        from: true,
        to: true,
        internal: "mp4",  // FFmpeg uses the mp4 muxer for m4a output
        category: "audio",
        lossless: false
      },
      {
        name: "AAC Audio",
        format: "aac",
        extension: "aac",
        mime: "audio/aac",
        from: true,
        to: true,
        internal: "aac",
        category: "audio",
        lossless: false
      },
      {
        name: "AIFF Audio",
        format: "aiff",
        extension: "aiff",
        mime: "audio/aiff",
        from: true,
        to: true,
        internal: "aiff",
        category: "audio",
        lossless: true
      },
      {
        name: "OGG Audio",
        format: "ogg",
        extension: "ogg",
        mime: "audio/ogg",
        from: true,
        to: true,
        internal: "ogg",
        category: "audio",
        lossless: false
      }
    ];

    this.#ffmpeg.terminate();
    this.ready = true;
  }

  async doConvert (
    inputFiles: FileData[],
    inputFormat: FileFormat,
    outputFormat: FileFormat,
    args?: string[]
  ): Promise<FileData[]> {

    if (!this.#ffmpeg) {
      throw "Handler not initialized.";
    }

    await this.reloadFFmpeg();

    let fileIndex = 0;
    let listString = "";
    for (const file of inputFiles) {
      const entryName = `file_${fileIndex++}.${inputFormat.extension}`;
      await this.#ffmpeg.writeFile(entryName, new Uint8Array(file.bytes));
      listString += `file '${entryName}'\n`;
    }
    await this.#ffmpeg.writeFile("list.txt", new TextEncoder().encode(listString));

    // Build the FFmpeg command
    const command = ["-hide_banner", "-f", "concat", "-safe", "0", "-i", "list.txt"];

    // Format-specific output flags
    if (outputFormat.mime === "video/mp4" || outputFormat.format === "m4a") {
      // yuv420p ensures broad compatibility for mp4 video;
      // for m4a we also need to tell FFmpeg to write an m4a-compatible mp4
      command.push("-pix_fmt", "yuv420p");
    }
    if (outputFormat.format === "m4a") {
      // Strip video streams so output is audio-only inside the mp4 container
      command.push("-vn");
    }
    if (outputFormat.format === "webm") {
      // libvorbis is the safest widely-supported audio codec for webm in WASM FFmpeg
      command.push("-c:a", "libvorbis");
    }

    command.push("-f", outputFormat.internal);
    if (args) command.push(...args);
    command.push("output");

    const stdout = await this.getStdout(async () => {
      await this.#ffmpeg!.exec(command);
    });

    // Clean up input files
    for (let i = 0; i < fileIndex; i++) {
      const entryName = `file_${i}.${inputFormat.extension}`;
      await this.#ffmpeg.deleteFile(entryName);
    }

    if (stdout.includes("Conversion failed!\n")) {

      const oldArgs = args ? args : [];

      // Auto-retry with sample rate fix if the codec rejects the input rate
      if (stdout.includes("does not support that sample rate, choose from (") && !oldArgs.includes("-ar")) {
        const acceptedBitrate = stdout.split("does not support that sample rate, choose from (")[1].split(", ")[0];
        return this.doConvert(inputFiles, inputFormat, outputFormat, [...oldArgs, "-ar", acceptedBitrate]);
      }

      throw stdout;
    }

    // Validate output
    let fileData;
    try {
      fileData = await this.#ffmpeg.readFile("output");
    } catch (e) {
      throw `Output file not created: ${e}`;
    }

    if (!fileData || (fileData instanceof Uint8Array && fileData.length === 0)) {
      throw "FFmpeg failed to produce output file";
    }

    let bytes: Uint8Array;
    if (!(fileData instanceof Uint8Array)) {
      bytes = new TextEncoder().encode(fileData);
    } else {
      bytes = new Uint8Array(fileData.buffer);
    }

    await this.#ffmpeg.deleteFile("output");
    await this.#ffmpeg.deleteFile("list.txt");

    const baseName = inputFiles[0].name.split(".")[0];
    const name = baseName + "." + outputFormat.extension;

    return [{ bytes, name }];

  }

}

export default FFmpegHandler;