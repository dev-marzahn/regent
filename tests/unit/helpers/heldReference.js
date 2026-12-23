export class ReferenceThatSurvivesGarbageCollection {
  #target;
  constructor(target) {
    this.#target = target;
  }
  deref() {
    return this.#target;
  }
}
