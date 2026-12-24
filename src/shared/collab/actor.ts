/**
 * Who caused a record. A person, a host and an agent are different kinds of actor and
 * never stand in for one another. The host sets an actor only from a source it has
 * verified: a hub-signed command token or this desktop's signed-in session for a person,
 * its own registration for a host, the runtime for an agent's own output. A name or id
 * claimed in a client message is never an actor. A record without an actor names no
 * one, such as one this profile's local user made while not signed in.
 */
export type RecordActor = PersonActor | HostActor | AgentActor;

export interface PersonActor {
  kind: 'PERSON';
  /** The hub's stable account id. */
  personId: string;
  /** The name shown for the person when the record was made; names can change later. */
  displayName: string;
  /** How the host established this identity. There is no unverified variant. */
  verifiedBy: 'HUB_TOKEN' | 'LOCAL_SESSION';
}

export interface HostActor {
  kind: 'HOST';
  /** The registered machine identity of a desktop or runner. */
  hostId: string;
}

export interface AgentActor {
  kind: 'AGENT';
  runtimeId: string;
  runId: string;
}
