import { withDemoControls } from '../public/demo-controls.tsx'
import ExampleAnchorStablePlacement from './stable-placement.example.tsx'

export default withDemoControls({ preferStablePlacement: ['on', 'off'] }, (handle) => () => (
  <ExampleAnchorStablePlacement
    preferStablePlacement={handle.props.preferStablePlacement === 'on'}
  />
))
