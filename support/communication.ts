import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Session-local service published by the inbox extension. Addresses are opaque. */
export const COMMUNICATION = "silicon-housekeeping:communication";
export const EXPORT_CHANNEL = "silicon-housekeeping:export-threads";
export const RECEIVED = "Received in recipient inbox for review.";
export type Reply = (brief?: string) => void;

export type Delivery = "received" | "refused" | "unavailable" | "uncertain";
export interface InitialPrompt {
	ticket: string;
	message: string;
	title?: string;
}

export interface Communication {
	address: string;
	peers(signal?: AbortSignal, launch?: { marker: string; block: string }): Promise<Array<{
		to: string; short: string; conversation: string; project: string;
	}>>;
	sendPrompt(to: string, prompt: InitialPrompt, signal?: AbortSignal): Promise<Delivery>;
	requestBrief(to: string, signal: AbortSignal): Promise<string>;
	sendToLauncher(report: string, signal?: AbortSignal): Promise<string>;
}

/** Look up the current registration, never a service from a replaced session. */
export function communication(pi: ExtensionAPI, session: string) {
	let service: Communication | undefined;
	pi.events.emit(COMMUNICATION, (owner: string, candidate: Communication) => {
		if (owner === session) service = candidate;
	});
	return service;
}
