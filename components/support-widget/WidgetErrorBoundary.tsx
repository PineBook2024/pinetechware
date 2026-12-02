import React from "react";

interface State { failed: boolean; }

export class WidgetErrorBoundary extends React.Component<React.PropsWithChildren, State> {
  state: State = { failed: false };
  static getDerivedStateFromError(): State { return { failed: true }; }
  componentDidCatch(): void { /* Keep widget failures isolated from the live site. */ }
  render() { return this.state.failed ? null : this.props.children; }
}
