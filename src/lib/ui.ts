export type Page = "solve" | "sessions" | "video" | "connect" | "settings";

export type TimerPhase = "idle" | "inspection" | "running";

export type ToastFn = (kind: "success" | "error" | "info", title: string, message?: string) => void;
