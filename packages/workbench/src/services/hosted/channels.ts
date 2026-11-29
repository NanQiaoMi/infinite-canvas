import type { ModelChannel } from "@infinite-canvas/shared/channels";
import type { ChannelAdapter } from "@workbench/services/channels/runtime";

/** 渠道完全由服务端下发，页面只读；保存操作交给管理后台。 */
export function createHostedChannels(channels: ModelChannel[]): ChannelAdapter {
    return {
        async load() {
            return channels;
        },
        async save() {
            return channels;
        },
        async listModels(_channel, group) {
            return group.models.map((model) => model.name);
        },
    };
}
