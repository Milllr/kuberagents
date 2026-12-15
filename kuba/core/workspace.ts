import { currentBranch, isDefaultBranch, issueFromBranch, mainCheckout, repoRoot } from './git.ts';
import { laneFromBranch, loadLanes, type Lanes } from './lanes.ts';

export class Workspace {
  readonly root: string;
  #branch: string | undefined;
  #lanes: Lanes | undefined;
  #main: string | undefined;
  #onDefaultBranch: boolean | undefined;

  constructor(root: string) {
    this.root = root;
  }

  static at(cwd: string): Workspace | null {
    const root = repoRoot(cwd);
    return root ? new Workspace(root) : null;
  }

  get branch(): string {
    this.#branch ??= currentBranch(this.root);
    return this.#branch;
  }

  get lanes(): Lanes {
    this.#lanes ??= loadLanes(this.root);
    return this.#lanes;
  }

  get lane(): string | null {
    return process.env.KUBA_LANE || laneFromBranch(this.branch, this.lanes);
  }

  get issue(): number | null {
    return Number(process.env.KUBA_ISSUE) || issueFromBranch(this.branch);
  }

  get main(): string {
    this.#main ??= mainCheckout(this.root) ?? this.root;
    return this.#main;
  }

  get onDefaultBranch(): boolean {
    this.#onDefaultBranch ??= !laneFromBranch(this.branch, this.lanes) && isDefaultBranch(this.branch, this.root);
    return this.#onDefaultBranch;
  }
}
