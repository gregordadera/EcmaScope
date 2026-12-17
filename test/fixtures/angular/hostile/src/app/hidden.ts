import { Component, Pipe } from "@angular/core";

const SELECTOR = "app-hidden";
const NAME = "hidden";

/** A selector from a constant: templates cannot be matched to it without running code. */
@Component({ selector: SELECTOR, template: "<i>hidden</i>" })
export class HiddenComponent {}

@Pipe({ name: NAME })
export class HiddenPipe {
  transform(value: string): string {
    return value;
  }
}
