import { Component } from "@angular/core";

@Component({ selector: "app-menu", template: "<p>menu</p>" })
export class MenuComponent {}

/** Looks like a route, but nothing here imports the router. */
export const MENU = [{ path: "menu", component: MenuComponent }];
