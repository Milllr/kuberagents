import { currentBranch, isDefaultBranch, issueFromBranch, mainCheckout, repoRoot } from './git.mjs';
import { laneFromBranch, loadLanes } from './lanes.mjs';

export class Workspace {
  #branch;
  #lanes;
  #main;
  #onDefaultBranch;

  constructor(root) {
    this.root = root;
  }

  static at(cwd) {
    const root = repoRoot(cwd);
    return root ? new Workspace(root) : null;
  }

  get branch() {
    this.#branch ??= currentBranch(this.root);
    return this.#branch;
  }

  get lanes() {
    this.#lanes ??= loadLanes(this.root);
    return this.#lanes;
  }

  get lane() {
    return process.env.HW_LANE || laneFromBranch(this.branch, this.lanes);
  }

  get issue() {
    return Number(process.env.HW_ISSUE) || issueFromBranch(this.branch);
  }

  get main() {
    this.#main ??= mainCheckout(this.root) ?? this.root;
    return this.#main;
  }

  get onDefaultBranch() {
    this.#onDefaultBranch ??= !laneFromBranch(this.branch, this.lanes) && isDefaultBranch(this.branch, this.root);
    return this.#onDefaultBranch;
  }
}
