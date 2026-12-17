import { Component, NgModule } from "@angular/core";

@Component({ selector: "app-legacy", template: "<p>legacy</p>" })
export class LegacyComponent {}

@NgModule({ declarations: [LegacyComponent], bootstrap: [LegacyComponent] })
export class LegacyModule {}
