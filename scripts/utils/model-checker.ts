/**
 * Lightweight, zero-dependency explicit-state model checker for TypeScript.
 *
 * Performs breadth-first reachability (guaranteeing minimal-length safety
 * counterexamples), iterative Tarjan SCC liveness checking under weak fairness
 * (`WF_vars(Next)`), and transition-covering trace extraction for Model-Based
 * Testing (MBT) directly against live TypeScript implementations.
 */

export interface Transition<state, action> {
  action: action
  next: state
}

export type LivenessProperty<state> =
  | {
      kind: 'eventually'
      predicate: (state: Readonly<state>) => boolean
    }
  | {
      kind: 'leadsTo'
      when: (state: Readonly<state>) => boolean
      eventually: (state: Readonly<state>) => boolean
    }

export type Model<state, action> = {
  /** Returns all enabled transitions from `state`. */
  next: (state: Readonly<state>) => Iterable<Transition<state, action>>
  /** Canonical state key for deduplication. Defaults to deterministic serialization. */
  fingerprint?: (state: Readonly<state>) => string
  /** Safety invariants checked on every reachable state. */
  invariants?: Record<string, (state: Readonly<state>) => boolean>
  /** Temporal liveness properties checked under weak fairness of non-stuttering steps. */
  liveness?: Record<string, LivenessProperty<state>>
  /** Upper bound on distinct states before aborting search (default: 200_000). */
  maxStates?: number
} & (
  | {
      /** Returns the single initial state. */
      init: () => state
      initStates?: never
    }
  | {
      init?: never
      /** Returns one or more initial states. */
      initStates: () => Iterable<state>
    }
)

export interface TraceStep<state, action> {
  action?: action
  state: state
}

export interface SafetyViolation<state, action> {
  kind: 'safety'
  property: string
  trace: Array<TraceStep<state, action>>
}

export interface LivenessViolation<state, action> {
  kind: 'liveness'
  property: string
  /** Path from an initial state to the start of the unfair/non-progressing cycle. */
  stem: Array<TraceStep<state, action>>
  /** Repeating cycle of states (single terminal/stutter state, or multi-state livelock loop). */
  cycle: Array<TraceStep<state, action>>
}

export interface StateLimitExceeded {
  kind: 'state_limit_exceeded'
  maxStates: number
}

export type Violation<state, action> =
  | SafetyViolation<state, action>
  | LivenessViolation<state, action>
  | StateLimitExceeded

export interface CheckStats {
  distinctStates: number
  totalTransitions: number
  maxDepth: number
  durationMs: number
}

export interface StateGraph<state, action> {
  states: state[]
  initialIds: number[]
  depths: number[]
  parents: Array<{ from: number; action: action; edgeIdx: number } | undefined>
  edges: Array<Array<{ action: action; to: number }>>
}

export type CheckResult<state, action> =
  | {
      ok: true
      violation?: undefined
      stats: CheckStats
      graph: StateGraph<state, action>
    }
  | {
      ok: false
      violation: Violation<state, action>
      stats: CheckStats
      graph: StateGraph<state, action>
    }

const DEFAULT_MAX_STATES = 200_000

/**
 * Produces a deterministic canonical string for plain JSON-like values, Dates, RegExps, Maps, and Sets.
 * Rejects unsupported class instances and symbol-keyed objects instead of silently collapsing them.
 * Note: `-0` and `+0` share the same canonical string `'0'`; supply a custom `fingerprint` if needed.
 *
 * @param value Value to serialize deterministically.
 * @returns Canonical string representation suitable for state fingerprinting.
 */
export function canonicalFingerprint(value: unknown): string {
  if (value === null) return 'null'
  let type = typeof value
  if (type === 'boolean' || type === 'number') return String(value)
  if (type === 'bigint') return `${value}n`
  if (type === 'string') return JSON.stringify(value)
  if (type === 'undefined') return 'undefined'

  if (Array.isArray(value)) {
    let items: string[] = []
    for (let i = 0; i < value.length; i++) {
      items.push(i in value ? canonicalFingerprint(value[i]) : '<hole>')
    }
    return `[${items.join(',')}]`
  }

  if (value instanceof Set) {
    let items = Array.from(value, (item) => canonicalFingerprint(item)).sort()
    return `Set(${items.join(',')})`
  }

  if (value instanceof Map) {
    let entries = Array.from(
      value.entries(),
      ([k, v]) => `${canonicalFingerprint(k)}=>${canonicalFingerprint(v)}`,
    ).sort()
    return `Map(${entries.join(',')})`
  }

  if (value instanceof Date) {
    return `Date(${value.getTime()})`
  }

  if (value instanceof RegExp) {
    return `RegExp(${JSON.stringify(value.source)},${JSON.stringify(value.flags)})`
  }

  if (type === 'object') {
    let proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      let name = (value as { constructor?: { name?: string } }).constructor?.name ?? 'Object'
      throw new TypeError(
        `Unsupported non-plain object (${name}) in model state; provide a custom fingerprint`,
      )
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new TypeError(
        'Unsupported symbol-keyed object in model state; provide a custom fingerprint',
      )
    }
    let record = value as Record<string, unknown>
    let keys = Object.keys(record).sort()
    let parts = keys.map((key) => `${JSON.stringify(key)}:${canonicalFingerprint(record[key])}`)
    return `{${parts.join(',')}}`
  }

  throw new TypeError(`Unsupported value type in model state: ${type}`)
}

function reconstructPath<state, action>(
  graph: StateGraph<state, action>,
  targetId: number,
): Array<TraceStep<state, action>> {
  let steps: Array<TraceStep<state, action>> = []
  let current: number | undefined = targetId
  while (current !== undefined) {
    let parent: { from: number; action: action; edgeIdx: number } | undefined =
      graph.parents[current]
    steps.push({
      action: parent?.action,
      state: graph.states[current],
    })
    current = parent?.from
  }
  steps.reverse()
  return steps
}

function findShortestPathInSet<state, action>(
  graph: StateGraph<state, action>,
  startId: number,
  targetIds: Set<number>,
  allowedIds: Set<number>,
): { steps: Array<TraceStep<state, action>>; targetId: number } | undefined {
  if (targetIds.has(startId)) {
    return { steps: [{ state: graph.states[startId] }], targetId: startId }
  }

  let visited = new Set<number>([startId])
  let prev = new Map<number, { from: number; action: action }>()
  let queue: number[] = [startId]
  let head = 0

  while (head < queue.length) {
    let u = queue[head++]
    for (let edge of graph.edges[u]) {
      if (!allowedIds.has(edge.to) || visited.has(edge.to)) continue
      visited.add(edge.to)
      prev.set(edge.to, { from: u, action: edge.action })
      if (targetIds.has(edge.to)) {
        let steps: Array<TraceStep<state, action>> = []
        let cur: number | undefined = edge.to
        while (cur !== undefined && cur !== startId) {
          let p: { from: number; action: action } = prev.get(cur)!
          steps.push({ action: p.action, state: graph.states[cur] })
          cur = p.from
        }
        steps.push({ state: graph.states[startId] })
        steps.reverse()
        return { steps, targetId: edge.to }
      }
      queue.push(edge.to)
    }
  }
  return undefined
}

function findShortestCycleInScc<state, action>(
  graph: StateGraph<state, action>,
  scc: Set<number>,
  entryId: number,
): Array<TraceStep<state, action>> {
  // BFS from entryId's non-self neighbors inside the SCC back to entryId.
  let visited = new Set<number>()
  let prev = new Map<number, { from: number; action: action }>()
  let queue: number[] = []

  for (let edge of graph.edges[entryId]) {
    if (edge.to === entryId || !scc.has(edge.to)) continue
    if (!visited.has(edge.to)) {
      visited.add(edge.to)
      prev.set(edge.to, { from: entryId, action: edge.action })
      queue.push(edge.to)
    }
  }

  let head = 0
  while (head < queue.length) {
    let u = queue[head++]
    for (let edge of graph.edges[u]) {
      if (!scc.has(edge.to)) continue
      if (edge.to === entryId) {
        let cycle: Array<TraceStep<state, action>> = [
          { action: edge.action, state: graph.states[entryId] },
        ]
        let cur = u
        while (cur !== entryId) {
          let p = prev.get(cur)!
          cycle.push({ action: p.action, state: graph.states[cur] })
          cur = p.from
        }
        cycle.reverse()
        return cycle
      }
      if (!visited.has(edge.to)) {
        visited.add(edge.to)
        prev.set(edge.to, { from: u, action: edge.action })
        queue.push(edge.to)
      }
    }
  }

  return [{ state: graph.states[entryId] }]
}

// Iterative Tarjan strongly connected components restricted to `subgraphNodes`.
function computeSccs<state, action>(
  graph: StateGraph<state, action>,
  subgraphNodes: Set<number>,
): number[][] {
  let indexCounter = 0
  let index = new Map<number, number>()
  let lowlink = new Map<number, number>()
  let onStack = new Set<number>()
  let tarjanStack: number[] = []
  let sccs: number[][] = []

  interface Frame {
    node: number
    edgeIdx: number
  }

  for (let startNode of subgraphNodes) {
    if (index.has(startNode)) continue

    let callStack: Frame[] = [{ node: startNode, edgeIdx: 0 }]
    index.set(startNode, indexCounter)
    lowlink.set(startNode, indexCounter)
    indexCounter++
    tarjanStack.push(startNode)
    onStack.add(startNode)

    while (callStack.length > 0) {
      let frame = callStack[callStack.length - 1]
      let edges = graph.edges[frame.node]

      if (frame.edgeIdx < edges.length) {
        let target = edges[frame.edgeIdx++].to
        if (!subgraphNodes.has(target)) continue

        if (!index.has(target)) {
          index.set(target, indexCounter)
          lowlink.set(target, indexCounter)
          indexCounter++
          tarjanStack.push(target)
          onStack.add(target)
          callStack.push({ node: target, edgeIdx: 0 })
        } else if (onStack.has(target)) {
          lowlink.set(frame.node, Math.min(lowlink.get(frame.node)!, index.get(target)!))
        }
      } else {
        if (lowlink.get(frame.node) === index.get(frame.node)) {
          let component: number[] = []
          while (true) {
            let w = tarjanStack.pop()!
            onStack.delete(w)
            component.push(w)
            if (w === frame.node) break
          }
          sccs.push(component)
        }
        callStack.pop()
        if (callStack.length > 0) {
          let parent = callStack[callStack.length - 1].node
          lowlink.set(parent, Math.min(lowlink.get(parent)!, lowlink.get(frame.node)!))
        }
      }
    }
  }

  return sccs
}

function hasNonStutteringEdge<state, action>(
  graph: StateGraph<state, action>,
  nodeId: number,
): boolean {
  for (let edge of graph.edges[nodeId]) {
    if (edge.to !== nodeId) return true
  }
  return false
}

// Checks `when ~> eventually` under weak fairness of non-stuttering transitions (`WF_vars(Next)`).
//
// A violation exists iff there is a reachable state `u` satisfying `when(u) && !eventually(u)`
// from which a path in the `!eventually` subgraph reaches either:
//   1. A terminal/stutter-only state (no non-stuttering outgoing edge in the full graph), or
//   2. A nontrivial strongly connected component (`|SCC| >= 2`) inside the `!eventually` subgraph.
function checkLivenessProperty<state, action>(
  graph: StateGraph<state, action>,
  propertyName: string,
  property: LivenessProperty<state>,
): LivenessViolation<state, action> | undefined {
  let targetPredicate = property.kind === 'eventually' ? property.predicate : property.eventually

  let nonTargetNodes = new Set<number>()
  for (let id = 0; id < graph.states.length; id++) {
    if (!targetPredicate(graph.states[id])) {
      nonTargetNodes.add(id)
    }
  }

  if (nonTargetNodes.size === 0) return undefined

  let triggerIds: number[] = []
  if (property.kind === 'eventually') {
    for (let id of graph.initialIds) {
      if (nonTargetNodes.has(id)) triggerIds.push(id)
    }
  } else {
    for (let id of nonTargetNodes) {
      if (property.when(graph.states[id])) triggerIds.push(id)
    }
  }

  if (triggerIds.length === 0) return undefined

  let sccs = computeSccs(graph, nonTargetNodes)
  let badTrapNodes = new Set<number>()
  let nodeToBadScc = new Map<number, Set<number>>()

  for (let component of sccs) {
    if (component.length >= 2) {
      let sccSet = new Set(component)
      for (let nodeId of component) {
        badTrapNodes.add(nodeId)
        nodeToBadScc.set(nodeId, sccSet)
      }
    } else {
      let onlyNode = component[0]
      if (!hasNonStutteringEdge(graph, onlyNode)) {
        badTrapNodes.add(onlyNode)
      }
    }
  }

  if (badTrapNodes.size === 0) return undefined

  // Search from triggers in BFS depth order to report a compact counterexample.
  for (let triggerId of triggerIds) {
    let toTrap = findShortestPathInSet(graph, triggerId, badTrapNodes, nonTargetNodes)
    if (!toTrap) continue

    let prefix = reconstructPath(graph, triggerId)
    let stem = [...prefix, ...toTrap.steps.slice(1)]
    let trapId = toTrap.targetId

    let scc = nodeToBadScc.get(trapId)
    let selfLoop = !scc ? graph.edges[trapId].find((edge) => edge.to === trapId) : undefined
    let cycle = scc
      ? findShortestCycleInScc(graph, scc, trapId)
      : [
          selfLoop
            ? { action: selfLoop.action, state: graph.states[trapId] }
            : { state: graph.states[trapId] },
        ]

    return {
      kind: 'liveness',
      property: propertyName,
      stem,
      cycle,
    }
  }

  return undefined
}

/**
 * Exhaustively model-checks `model` via breadth-first state exploration (safety)
 * and iterative Tarjan SCC analysis (liveness under weak fairness).
 *
 * @param model State machine specification with invariants and optional liveness properties.
 * @returns Verification result containing any minimal counterexample, statistics, and full graph.
 */
export function checkModel<state, action>(model: Model<state, action>): CheckResult<state, action> {
  let startTime = performance.now()
  let fingerprint = model.fingerprint ?? canonicalFingerprint
  let maxStates = model.maxStates ?? DEFAULT_MAX_STATES
  if (!Number.isInteger(maxStates) || maxStates < 1) {
    throw new RangeError(`maxStates must be a positive integer, received ${maxStates}`)
  }
  let invariantEntries = Object.entries(model.invariants ?? {})
  let livenessEntries = Object.entries(model.liveness ?? {})

  let stateToId = new Map<string, number>()
  let graph: StateGraph<state, action> = {
    states: [],
    initialIds: [],
    depths: [],
    parents: [],
    edges: [],
  }

  let totalTransitions = 0
  let maxDepth = 0

  function makeStats(): CheckStats {
    return {
      distinctStates: graph.states.length,
      totalTransitions,
      maxDepth,
      durationMs: performance.now() - startTime,
    }
  }

  function finishOk(): CheckResult<state, action> {
    return { ok: true, stats: makeStats(), graph }
  }

  function finishViolation(violation: Violation<state, action>): CheckResult<state, action> {
    return { ok: false, violation, stats: makeStats(), graph }
  }

  function checkInvariants(stateId: number): SafetyViolation<state, action> | undefined {
    let state = graph.states[stateId]
    for (let [name, predicate] of invariantEntries) {
      if (!predicate(state)) {
        return {
          kind: 'safety',
          property: name,
          trace: reconstructPath(graph, stateId),
        }
      }
    }
    return undefined
  }

  let initialStates: state[] =
    model.initStates !== undefined ? Array.from(model.initStates()) : [model.init()]
  if (initialStates.length === 0) {
    throw new Error('Model must produce at least one initial state')
  }

  let queue: number[] = []
  for (let initState of initialStates) {
    let fp = fingerprint(initState)
    if (stateToId.has(fp)) continue
    if (graph.states.length >= maxStates) {
      return finishViolation({ kind: 'state_limit_exceeded', maxStates })
    }
    let id = graph.states.length
    stateToId.set(fp, id)
    graph.states.push(initState)
    graph.initialIds.push(id)
    graph.depths.push(0)
    graph.parents.push(undefined)
    graph.edges.push([])
    queue.push(id)

    let violation = checkInvariants(id)
    if (violation) return finishViolation(violation)
  }

  let head = 0
  while (head < queue.length) {
    let u = queue[head++]
    let state = graph.states[u]
    let nextDepth = graph.depths[u] + 1

    for (let { action, next } of model.next(state)) {
      let fp = fingerprint(next)
      let v = stateToId.get(fp)
      let isNewState = v === undefined

      if (isNewState) {
        if (graph.states.length >= maxStates) {
          return finishViolation({ kind: 'state_limit_exceeded', maxStates })
        }
        v = graph.states.length
        let edgeIdx = graph.edges[u].length
        stateToId.set(fp, v)
        graph.states.push(next)
        graph.depths.push(nextDepth)
        graph.parents.push({ from: u, action, edgeIdx })
        graph.edges.push([])
        if (nextDepth > maxDepth) maxDepth = nextDepth
        queue.push(v)
      }

      totalTransitions++
      graph.edges[u].push({ action, to: v! })

      if (isNewState) {
        let violation = checkInvariants(v!)
        if (violation) return finishViolation(violation)
      }
    }
  }

  for (let [name, livenessProp] of livenessEntries) {
    let violation = checkLivenessProperty(graph, name, livenessProp)
    if (violation) return finishViolation(violation)
  }

  return finishOk()
}

/**
 * Extracts a compact set of complete traces (from an initial state to a terminal state)
 * that achieves 100% transition coverage over every non-stuttering edge in `graph`.
 *
 * Unlike randomized simulation, every reachable transition in the specification is
 * guaranteed to be exercised at least once.
 *
 * @param graph Complete state graph returned by {@link checkModel}.
 * @param isTerminal Predicate identifying terminal states (defaults to states with no non-stuttering outgoing edge).
 * @returns List of traces covering every non-stuttering edge in `graph`.
 */
export function extractTransitionCoveringTraces<state, action>(
  graph: StateGraph<state, action>,
  isTerminal: (state: Readonly<state>, nodeId: number) => boolean = (_state, nodeId) =>
    !hasNonStutteringEdge(graph, nodeId),
): Array<Array<TraceStep<state, action>>> {
  let nodeCount = graph.states.length
  let reverseEdges: Array<Array<{ from: number; action: action; edgeIdx: number }>> = Array.from(
    { length: nodeCount },
    () => [],
  )
  for (let u = 0; u < nodeCount; u++) {
    for (let edgeIdx = 0; edgeIdx < graph.edges[u].length; edgeIdx++) {
      let edge = graph.edges[u][edgeIdx]
      if (edge.to !== u) {
        reverseEdges[edge.to].push({ from: u, action: edge.action, edgeIdx })
      }
    }
  }

  // Multi-source reverse BFS from all terminal states so any node has a shortest suffix to completion.
  let nextToTerminal: Array<{ action: action; to: number; edgeIdx: number } | undefined> =
    new Array(nodeCount)
  let canReachTerminal = new Set<number>()
  let revQueue: number[] = []
  for (let id = 0; id < nodeCount; id++) {
    if (isTerminal(graph.states[id], id)) {
      canReachTerminal.add(id)
      revQueue.push(id)
    }
  }
  let revHead = 0
  while (revHead < revQueue.length) {
    let v = revQueue[revHead++]
    for (let { from, action, edgeIdx } of reverseEdges[v]) {
      if (canReachTerminal.has(from)) continue
      canReachTerminal.add(from)
      nextToTerminal[from] = { action, to: v, edgeIdx }
      revQueue.push(from)
    }
  }

  let coveredEdges = new Set<string>()
  let traces: Array<Array<TraceStep<state, action>>> = []

  // Process deeper edges first so prefixes/suffixes naturally cover shallower edges too.
  let allNonStutteringEdges: Array<{ u: number; edgeIdx: number; depth: number }> = []
  for (let u = 0; u < nodeCount; u++) {
    for (let edgeIdx = 0; edgeIdx < graph.edges[u].length; edgeIdx++) {
      let edge = graph.edges[u][edgeIdx]
      if (edge.to === u) continue
      allNonStutteringEdges.push({ u, edgeIdx, depth: graph.depths[u] })
    }
  }
  allNonStutteringEdges.sort((a, b) => b.depth - a.depth)

  function markPathCovered(nodeIds: number[], edgeIndices: number[]): void {
    for (let i = 0; i < edgeIndices.length; i++) {
      coveredEdges.add(`${nodeIds[i]}:${edgeIndices[i]}`)
    }
  }

  for (let { u, edgeIdx } of allNonStutteringEdges) {
    let key = `${u}:${edgeIdx}`
    if (coveredEdges.has(key)) continue

    // 1. Prefix from init to u
    let prefixIds: number[] = []
    let prefixSteps: Array<TraceStep<state, action>> = []
    let prefixEdgeIndices: number[] = []
    let cur: number | undefined = u
    while (cur !== undefined) {
      let parent: { from: number; action: action; edgeIdx: number } | undefined = graph.parents[cur]
      prefixIds.push(cur)
      prefixSteps.push({ action: parent?.action, state: graph.states[cur] })
      if (parent !== undefined) {
        prefixEdgeIndices.push(parent.edgeIdx)
      }
      cur = parent?.from
    }
    prefixIds.reverse()
    prefixSteps.reverse()
    prefixEdgeIndices.reverse()

    // 2. Target edge (u -> v)
    let targetEdge = graph.edges[u][edgeIdx]
    prefixIds.push(targetEdge.to)
    prefixSteps.push({ action: targetEdge.action, state: graph.states[targetEdge.to] })
    prefixEdgeIndices.push(edgeIdx)

    // 3. Shortest suffix from v to a terminal state
    let tail = targetEdge.to
    let seenInSuffix = new Set<number>([tail])
    while (!isTerminal(graph.states[tail], tail)) {
      let step = nextToTerminal[tail]
      if (!step || seenInSuffix.has(step.to)) break
      seenInSuffix.add(step.to)
      prefixIds.push(step.to)
      prefixSteps.push({ action: step.action, state: graph.states[step.to] })
      prefixEdgeIndices.push(step.edgeIdx)
      tail = step.to
    }

    markPathCovered(prefixIds, prefixEdgeIndices)
    traces.push(prefixSteps)
  }

  return traces
}
