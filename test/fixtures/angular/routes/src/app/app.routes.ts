import type { Routes } from "@angular/router";
import { HomeComponent } from "./home.component";
import { QuietComponent } from "./quiet.component";

const home = HomeComponent;

export const routes: Routes = [
  { path: "", component: home },
  { path: "lazy", loadComponent: () => import("./lazy.component").then(m => m.LazyComponent) },
  { path: "default", loadComponent: () => import("./default.component").then(m => m.default) },
  { path: "alone", loadComponent: () => import("./alone.component") },
  { path: "awaited", loadComponent: async () => (await import("./awaited.component")).AwaitedComponent },
  { path: "quiet", component: QuietComponent },
  { path: "admin", loadChildren: () => import("./admin.module").then(m => m.AdminModule) },
];
