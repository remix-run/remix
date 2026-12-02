import { withDemoControls } from '../public/demo-controls.tsx'
import ExampleTooltipTrackCursor from './track-cursor.example.tsx'

export default withDemoControls({ axis: ['x', 'y', 'both', 'none'] }, ExampleTooltipTrackCursor)
