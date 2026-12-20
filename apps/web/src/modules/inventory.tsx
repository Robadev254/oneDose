import { NavLink,Route,Routes } from "react-router-dom";
import type { SessionUser } from "../lib/identity";
import { canOperate,inventoryKey,inventoryPath } from "../lib/inventory";
import { NewOrder,OrderRoute,PurchaseOrders } from "./inventory-procurement";
import { StockApprovals,StockList,StockRoute } from "./inventory-stock";
import { WorkspaceUnavailable } from "./module-workspace";
import "./inventory.css";

export function InventoryWorkspace({user}:{user:SessionUser}) {
  const scope=[...inventoryKey,user.facility.id,user.id];
  return <div className="page-stack">
    <nav className="view-nav" aria-label="Inventory">
      <NavLink end to={inventoryPath}>Stock and expiry</NavLink>
      <NavLink to={`${inventoryPath}/orders`}>Purchase orders</NavLink>
      <NavLink to={`${inventoryPath}/approvals`}>Stock approvals</NavLink>
    </nav>
    <Routes>
      <Route index element={<StockList scope={scope}/>}/>
      <Route path="stock/:id" element={<StockRoute scope={scope} user={user}/>}/>
      <Route path="orders" element={<PurchaseOrders scope={scope} user={user}/>}/>
      <Route path="orders/new" element={canOperate(user)?<NewOrder scope={scope}/>:<WorkspaceUnavailable/>}/>
      <Route path="orders/:id" element={<OrderRoute scope={scope} user={user}/>}/>
      <Route path="approvals" element={<StockApprovals scope={scope} user={user}/>}/>
      <Route path="*" element={<WorkspaceUnavailable/>}/>
    </Routes>
  </div>;
}
