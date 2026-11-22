export interface IBufferStorage {
    buffers: Map<string, ArrayBuffer>
    /** scene teardown: drops every registered buffer */
    dispose: () => void
}
