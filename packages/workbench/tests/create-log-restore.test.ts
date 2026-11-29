import { describe, test } from "node:test";
import { expect } from "./helpers/expect";

import { restoreLogConfig, type AudioLog, type ImageLog, type VideoLog } from "../src/services/create/logs";

function imageLog(overrides: Partial<ImageLog> = {}): ImageLog {
    return {
        kind: "image", id: "image-1", generationId: "generation-1",
        slots: [{ id: "slot-1" }], createdAt: 0, title: "测试", prompt: "一只猫", time: "",
        model: "legacy-image", config: { model: "legacy-image", imageModel: "image-v2", quality: "high", size: "2K", count: "4" },
        references: [], durationMs: 0, successCount: 0, failCount: 0, imageCount: 4,
        size: "2K", quality: "high", status: "success", images: [],
        ...overrides,
    };
}

function videoLog(overrides: Partial<VideoLog> = {}): VideoLog {
    return {
        kind: "video", id: "video-1", generationId: "generation-1",
        createdAt: 0, title: "测试", prompt: "一段镜头", time: "",
        model: "legacy-video",
        config: { model: "legacy-video", videoModel: "video-v2", size: "1280x720", vquality: "1080p", videoSeconds: "8", videoGenerateAudio: false, videoWatermark: true, videoMode: "reference" },
        references: [], durationMs: 0, size: "1280x720", resolution: "1080p", seconds: "8", status: "success",
        ...overrides,
    };
}

function audioLog(overrides: Partial<AudioLog> = {}): AudioLog {
    return {
        kind: "audio", id: "audio-1", generationId: "generation-1",
        createdAt: 0, title: "测试", prompt: "一段旁白", time: "",
        model: "legacy-audio",
        config: { model: "legacy-audio", audioModel: "audio-v2", audioVoice: "verse", audioFormat: "wav", audioSpeed: "1.25" },
        references: [], durationMs: 0, size: "", status: "success",
        ...overrides,
    };
}

describe("从生成记录恢复参数", () => {
    test("图片记录恢复模型、清晰度、尺寸和数量", () => {
        expect(restoreLogConfig(imageLog())).toEqual({
            imageModel: "image-v2", quality: "high", size: "2K", count: "4",
        });
    });

    test("旧图片记录缺少 config 时退回记录展示字段", () => {
        const legacy = imageLog({ config: undefined as unknown as ImageLog["config"], model: "legacy-image", size: "1024x1024", quality: "medium", imageCount: 2 });
        expect(restoreLogConfig(legacy)).toEqual({
            imageModel: "legacy-image", quality: "medium", size: "1024x1024", count: "2",
        });
    });

    test("视频记录恢复尺寸、分辨率、秒数与开关", () => {
        expect(restoreLogConfig(videoLog())).toEqual({
            videoModel: "video-v2", videoSize: "1280x720", vquality: "1080p", videoSeconds: "8",
            videoGenerateAudio: false, videoWatermark: true, videoMode: "reference",
        });
    });

    test("旧视频记录缺少 config 时退回 resolution 与 seconds", () => {
        const legacy = videoLog({ config: undefined as unknown as VideoLog["config"], model: "legacy-video", resolution: "720p", seconds: "5", size: "1280x720" });
        expect(restoreLogConfig(legacy)).toEqual({
            videoModel: "legacy-video", videoSize: "1280x720", vquality: "720p", videoSeconds: "5",
        });
    });

    test("音频记录恢复音色、格式和语速，并纠正非法取值", () => {
        expect(restoreLogConfig(audioLog())).toEqual({
            audioModel: "audio-v2", audioVoice: "verse", audioFormat: "wav", audioSpeed: "1.25",
        });
        const invalid = audioLog({ config: { model: "legacy-audio", audioModel: "audio-v2", audioVoice: "unknown", audioFormat: "unknown", audioSpeed: "9x" } });
        expect(restoreLogConfig(invalid)).toEqual({
            audioModel: "audio-v2", audioVoice: "alloy", audioFormat: "mp3", audioSpeed: "1",
        });
    });
});
