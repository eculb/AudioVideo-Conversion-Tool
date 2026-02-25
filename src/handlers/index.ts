import type { FormatHandler } from "../FormatHandler.ts";
import FFmpegHandler from "./FFmpeg.ts";

const handlers: FormatHandler[] = [];
try { handlers.push(new FFmpegHandler()) } catch (_) { };

export default handlers;