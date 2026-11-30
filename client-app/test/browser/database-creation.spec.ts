import type { NetworkModel } from "../../shared/model";
import { expect, test } from "./support/test";

const network: NetworkModel = {
  id: "application", name: "Application VPC", constructId: "ApplicationNetworkStack", cidr: "10.0.0.0/16",
  zones: 2, egressOnlyInternetGateway: false, natGateway: false, gatewayEndpoints: [], interfaceEndpoints: [],
  builtInProd: false, monthlyCost: { natGateway: 0, interfaceEndpoints: 0 }, subnets: [],
};

test("RDS is available for a project without a database and reviews a source-only declaration", async ({ page, studio }) => {
  for (const model of Object.values(studio.response.snapshot.models)) Object.assign(model, { networks: [network] });
  await studio.goto();
  await page.getByRole("button", { name: "Add to application", exact: true }).click();
  await page.getByRole("dialog", { name: "Add to application" }).getByRole("button", { name: "RDS", exact: true }).click();
  const creator = page.getByRole("dialog", { name: "Create RDS" });
  await expect(creator.getByRole("combobox", { name: "VPC", exact: true })).toHaveValue("application");
  await expect(creator.getByRole("combobox", { name: "Subnet", exact: true })).toHaveValue("isolated");
  await creator.getByRole("textbox", { name: "PostgreSQL database name" }).fill("test_db");
  await creator.getByRole("button", { name: "Review generated changes" }).click();
  const request = studio.requests.find(item => item.path === "/api/edits/batch/plan");
  expect(JSON.stringify(request?.body)).toContain('"kind":"database"');
  expect(JSON.stringify(request?.body)).toContain('"databaseName":"test_db"');
  expect(studio.requests.some(item => item.path === "/api/edits/batch/apply")).toBe(false);
});

test("Add to application omits RDS when a database is already registered", async ({ page, studio }) => {
  for (const model of Object.values(studio.response.snapshot.models)) Object.assign(model, { databaseNetworkId: network.id });
  await studio.goto();
  await page.getByRole("button", { name: "Add to application", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Add to application" }).getByRole("button", { name: "RDS", exact: true })).toHaveCount(0);
});
