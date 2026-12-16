import { withDemoControls } from '../public/demo-controls.tsx'
import ExampleTooltipDisabled from './disabled.example.tsx'

export default withDemoControls({ tooltip: ['disabled', 'enabled'] }, (handle) => () => (
  <ExampleTooltipDisabled disabled={handle.props.tooltip === 'disabled'} />
))
