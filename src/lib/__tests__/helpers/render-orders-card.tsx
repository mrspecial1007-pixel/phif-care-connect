import { Children, isValidElement, useRef, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { OrdersPage } from "@/routes/management.orders";

function elements(node: ReactNode): ReactElement<any>[] {
  return Children.toArray(node).flatMap(child => isValidElement<{ children?: ReactNode }>(child)
    ? [child, ...elements(child.props.children)] : []);
}

// The suite uses server rendering, without a DOM renderer. Invoke the real card
// handler during the harness render so React rerenders with its actual hook state.
export function renderExpandedOrdersCard(client: QueryClient, medicine: string) {
  function Harness() {
    const clicked = useRef(false);
    const page = OrdersPage();
    const tree = page.type(page.props);
    if (!clicked.current) {
      const article = elements(tree).find(element => element.type === "article"
        && elements(element.props.children).some(child => child.type === "h2" && child.props.children === medicine));
      const button = article && elements(article.props.children).find(element => element.type === "button"
        && element.props["aria-expanded"] === false);
      if (!button) throw new Error(`Collapsed order card not found: ${medicine}`);
      clicked.current = true;
      button.props.onClick();
    }
    return tree;
  }
  return renderToStaticMarkup(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
}
