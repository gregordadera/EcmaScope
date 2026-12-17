import { Component } from "@angular/core";

const TEMPLATE = "<b>from a constant</b>";

@Component({ selector: "app-up", templateUrl: "../../../outside.html" })
export class UpComponent {}

@Component({ selector: "app-absolute", templateUrl: "/etc/hosts.html" })
export class AbsoluteComponent {}

@Component({ selector: "app-drive", templateUrl: "C:\\Windows\\win.html" })
export class DriveComponent {}

@Component({ selector: "app-code", templateUrl: "../../secret.ts" })
export class CodeComponent {}

/** The test writes the file: the repository leaves files called .env out. */
@Component({ selector: "app-env", templateUrl: "../../.env" })
export class EnvComponent {}

@Component({ selector: "app-missing", templateUrl: "./missing.html" })
export class MissingComponent {}

@Component({ selector: "app-constant", template: TEMPLATE })
export class ConstantComponent {}

/** The test puts a link to a folder outside the project here. */
@Component({ selector: "app-link", templateUrl: "./linked/link.html" })
export class LinkComponent {}

/** The test writes a template of more than 2 MB here. */
@Component({ selector: "app-large", templateUrl: "./large.html" })
export class LargeComponent {}

/** The test writes ten thousand nested elements here. */
@Component({ selector: "app-deep", templateUrl: "./deep.html" })
export class DeepComponent {
  save(): void {}
}
