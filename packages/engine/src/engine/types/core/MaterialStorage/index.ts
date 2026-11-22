import { type IMaterial } from '../Mesh'

export interface IMaterialStorage {
    materials: Map<string, IMaterial>
    /**
     * scene teardown: destroys every material-owned GPU texture (deduped —
     * materials share texture entries) and clears the registry
     */
    dispose: () => void
}
