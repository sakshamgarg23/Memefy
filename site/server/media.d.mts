import type { IncomingMessage, ServerResponse } from 'node:http';

export const contentTypes: Readonly<Record<string, string>>;
export function detectMedia(bytes: Buffer): { ext: string; kind: 'image' | 'video' } | undefined;
export function sendFile(request: IncomingMessage, response: ServerResponse, path: string, type: string, cache?: string): boolean;
