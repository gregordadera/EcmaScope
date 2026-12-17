import { Component as C } from "@angular/core";

/** Two components in one file, one of them with a template in quotes and a line break written as `\n`. */
@C({ selector: "app-on", template: '<b *ngIf="on">On</b>\n<i>{{ on ? "yes" : "no" }}</i>' })
export class OnBadgeComponent {
  on = true;
}

@C({ selector: "app-badges", template: "<app-on></app-on>" })
export class BadgesComponent {}
