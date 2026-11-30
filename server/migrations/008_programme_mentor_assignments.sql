-- Mentor programme assignments are separate from programme membership and mentorship.
-- The migration runner applies this file transactionally after migrations 001-007.

CREATE TABLE programme_mentor_assignments (
  id UUID PRIMARY KEY,
  programme_id UUID NOT NULL REFERENCES programmes(id) ON DELETE RESTRICT,
  mentor_user_id UUID NOT NULL REFERENCES mentor_profiles(user_id) ON DELETE RESTRICT,
  assigned_by_staff_user_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'ended')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  responded_at TIMESTAMPTZ,
  responded_by_user_id UUID,
  cancelled_at TIMESTAMPTZ,
  cancelled_by_staff_user_id UUID,
  ended_at TIMESTAMPTZ,
  ended_by_staff_user_id UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (programme_id, assigned_by_staff_user_id)
    REFERENCES programme_staff_assignments(programme_id, staff_user_id) ON DELETE RESTRICT,
  FOREIGN KEY (programme_id, cancelled_by_staff_user_id)
    REFERENCES programme_staff_assignments(programme_id, staff_user_id) ON DELETE RESTRICT,
  FOREIGN KEY (programme_id, ended_by_staff_user_id)
    REFERENCES programme_staff_assignments(programme_id, staff_user_id) ON DELETE RESTRICT,
  CHECK ((status IN ('accepted', 'declined', 'ended')) = (responded_at IS NOT NULL)),
  CHECK ((responded_at IS NULL) = (responded_by_user_id IS NULL)),
  CHECK (responded_by_user_id IS NULL OR responded_by_user_id = mentor_user_id),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK ((cancelled_at IS NULL) = (cancelled_by_staff_user_id IS NULL)),
  CHECK ((status = 'ended') = (ended_at IS NOT NULL)),
  CHECK ((ended_at IS NULL) = (ended_by_staff_user_id IS NULL))
);

CREATE UNIQUE INDEX programme_mentor_assignment_pair_open_unique
  ON programme_mentor_assignments (programme_id, mentor_user_id)
  WHERE status IN ('pending', 'accepted');
CREATE INDEX programme_mentor_assignments_programme_status_idx
  ON programme_mentor_assignments (programme_id, status, assigned_at DESC);
CREATE INDEX programme_mentor_assignments_mentor_status_idx
  ON programme_mentor_assignments (mentor_user_id, status, assigned_at DESC);

CREATE FUNCTION guard_programme_mentor_assignment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Programme mentor assignment history cannot be deleted'
      USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_history_immutable';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending'
      OR NEW.responded_at IS NOT NULL OR NEW.responded_by_user_id IS NOT NULL
      OR NEW.cancelled_at IS NOT NULL OR NEW.cancelled_by_staff_user_id IS NOT NULL
      OR NEW.ended_at IS NOT NULL OR NEW.ended_by_staff_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'Programme mentor assignments must begin pending'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_initial_state';
    END IF;
    IF EXISTS (
      SELECT 1 FROM programme_participants participant
      WHERE participant.programme_id = NEW.programme_id
        AND participant.participant_user_id = NEW.mentor_user_id
        AND participant.participant_role = 'mentor'
        AND participant.status = 'active'
    ) THEN
      RAISE EXCEPTION 'Mentor is already an active programme participant'
        USING ERRCODE = '23505', CONSTRAINT = 'programme_mentor_assignment_membership_active';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM programmes programme
      JOIN programme_staff_assignments staff_assignment
        ON staff_assignment.programme_id = programme.id
       AND staff_assignment.staff_user_id = NEW.assigned_by_staff_user_id
       AND staff_assignment.status = 'active'
      JOIN users mentor ON mentor.id = NEW.mentor_user_id
       AND mentor.role = 'mentor' AND mentor.account_status = 'active'
      WHERE programme.id = NEW.programme_id AND programme.status = 'active'
    ) THEN
      RAISE EXCEPTION 'Programme or Mentor is not available for assignment'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_scope';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.programme_id IS DISTINCT FROM OLD.programme_id
    OR NEW.mentor_user_id IS DISTINCT FROM OLD.mentor_user_id
    OR NEW.assigned_by_staff_user_id IS DISTINCT FROM OLD.assigned_by_staff_user_id
    OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at THEN
    RAISE EXCEPTION 'Programme mentor assignment identity is immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_identity_immutable';
  END IF;

  IF OLD.responded_at IS NOT NULL
    AND (NEW.responded_at IS DISTINCT FROM OLD.responded_at
      OR NEW.responded_by_user_id IS DISTINCT FROM OLD.responded_by_user_id) THEN
    RAISE EXCEPTION 'Assignment response history is immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_history_immutable';
  END IF;

  IF NEW.status = OLD.status THEN
    IF NEW.responded_at IS DISTINCT FROM OLD.responded_at
      OR NEW.responded_by_user_id IS DISTINCT FROM OLD.responded_by_user_id
      OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
      OR NEW.cancelled_by_staff_user_id IS DISTINCT FROM OLD.cancelled_by_staff_user_id
      OR NEW.ended_at IS DISTINCT FROM OLD.ended_at
      OR NEW.ended_by_staff_user_id IS DISTINCT FROM OLD.ended_by_staff_user_id THEN
      RAISE EXCEPTION 'Assignment response history is immutable'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_history_immutable';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD.status = 'pending' AND NEW.status IN ('accepted', 'declined', 'cancelled'))
    OR (OLD.status = 'accepted' AND NEW.status = 'ended')
  ) THEN
    RAISE EXCEPTION 'Invalid programme mentor assignment status transition'
      USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_status_transition';
  END IF;

  IF NEW.status IN ('accepted', 'declined') THEN
    IF NEW.responded_at IS NULL OR NEW.responded_by_user_id <> NEW.mentor_user_id
      OR NEW.cancelled_at IS NOT NULL OR NEW.cancelled_by_staff_user_id IS NOT NULL
      OR NEW.ended_at IS NOT NULL OR NEW.ended_by_staff_user_id IS NOT NULL
      OR NOT EXISTS (
        SELECT 1 FROM users mentor
         WHERE mentor.id = NEW.mentor_user_id AND mentor.role = 'mentor' AND mentor.account_status = 'active'
      )
      OR NOT EXISTS (
        SELECT 1 FROM programmes programme
         WHERE programme.id = NEW.programme_id AND programme.status = 'active'
      ) THEN
      RAISE EXCEPTION 'Only the assigned Mentor can respond to an active assignment'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_response_actor';
    END IF;
  ELSIF NEW.status = 'cancelled' THEN
    IF NEW.cancelled_at IS NULL OR NEW.cancelled_by_staff_user_id IS NULL
      OR NEW.responded_at IS NOT NULL OR NEW.responded_by_user_id IS NOT NULL
      OR NEW.ended_at IS NOT NULL OR NEW.ended_by_staff_user_id IS NOT NULL
      OR NOT EXISTS (
        SELECT 1 FROM programmes programme
        JOIN programme_staff_assignments staff_assignment
          ON staff_assignment.programme_id = programme.id
         AND staff_assignment.staff_user_id = NEW.cancelled_by_staff_user_id
         AND staff_assignment.status = 'active'
        WHERE programme.id = NEW.programme_id AND programme.status = 'active'
      ) THEN
      RAISE EXCEPTION 'Only authorised Staff can cancel a pending assignment'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_cancel_actor';
    END IF;
  ELSIF NEW.status = 'ended' THEN
    PERFORM pg_advisory_xact_lock(734205, 5);
    IF NEW.ended_at IS NULL OR NEW.ended_by_staff_user_id IS NULL
      OR NEW.cancelled_at IS NOT NULL OR NEW.cancelled_by_staff_user_id IS NOT NULL
      OR NOT EXISTS (
        SELECT 1 FROM programmes programme
        JOIN programme_staff_assignments staff_assignment
          ON staff_assignment.programme_id = programme.id
         AND staff_assignment.staff_user_id = NEW.ended_by_staff_user_id
         AND staff_assignment.status = 'active'
        WHERE programme.id = NEW.programme_id AND programme.status = 'active'
      ) THEN
      RAISE EXCEPTION 'Only authorised Staff can end an accepted assignment'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_end_actor';
    END IF;
    IF EXISTS (
      SELECT 1 FROM programme_relationships scope
      JOIN mentorship_relationships relationship ON relationship.id = scope.relationship_id
      WHERE scope.programme_id = NEW.programme_id
        AND relationship.mentor_user_id = NEW.mentor_user_id
        AND relationship.status = 'active'
    ) OR EXISTS (
      SELECT 1 FROM programme_relationships scope
      JOIN mentorship_relationships relationship ON relationship.id = scope.relationship_id
      JOIN mentorship_sessions session ON session.relationship_id = relationship.id
      WHERE scope.programme_id = NEW.programme_id
        AND relationship.mentor_user_id = NEW.mentor_user_id
        AND session.status = 'scheduled'
    ) OR EXISTS (
      SELECT 1 FROM programme_requests request_scope
      JOIN mentorship_requests request ON request.id = request_scope.request_id
      WHERE request_scope.programme_id = NEW.programme_id
        AND request.mentor_user_id = NEW.mentor_user_id
        AND request.status = 'pending'
    ) OR EXISTS (
      SELECT 1 FROM programme_match_proposals proposal
      WHERE proposal.programme_id = NEW.programme_id
        AND proposal.mentor_user_id = NEW.mentor_user_id
        AND proposal.status IN ('proposed', 'awaiting_mentor', 'awaiting_mentee')
    ) THEN
      RAISE EXCEPTION 'Mentor assignment has active mentorship work or open proposals'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_has_active_work';
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER programme_mentor_assignment_guard
  BEFORE INSERT OR UPDATE OR DELETE ON programme_mentor_assignments
  FOR EACH ROW EXECUTE FUNCTION guard_programme_mentor_assignment();

CREATE FUNCTION prevent_truncate_programme_mentor_assignment_history()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Programme mentor assignment history cannot be truncated'
    USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_assignment_history_truncate';
END;
$$;

CREATE TRIGGER programme_mentor_assignment_history_no_truncate
  BEFORE TRUNCATE ON programme_mentor_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_truncate_programme_mentor_assignment_history();

CREATE FUNCTION sync_programme_mentor_assignment_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'accepted' THEN
    INSERT INTO programme_participants
      (programme_id, participant_user_id, participant_role, status, assigned_by_user_id)
    VALUES (NEW.programme_id, NEW.mentor_user_id, 'mentor', 'active', NEW.assigned_by_staff_user_id)
    ON CONFLICT (programme_id, participant_user_id)
    DO UPDATE SET status = 'active',
                  assigned_by_user_id = EXCLUDED.assigned_by_user_id,
                  updated_at = now()
      WHERE programme_participants.status = 'removed';
  ELSIF OLD.status = 'accepted' AND NEW.status = 'ended' THEN
    UPDATE programme_participants
       SET status = 'removed', assigned_by_user_id = NEW.ended_by_staff_user_id, updated_at = now()
     WHERE programme_id = NEW.programme_id
       AND participant_user_id = NEW.mentor_user_id
       AND participant_role = 'mentor'
       AND status = 'active';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER programme_mentor_assignment_membership_sync
  AFTER UPDATE OF status ON programme_mentor_assignments
  FOR EACH ROW EXECUTE FUNCTION sync_programme_mentor_assignment_membership();

CREATE FUNCTION guard_programme_mentor_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.participant_role = 'mentor' AND NEW.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM programme_mentor_assignments assignment
        WHERE assignment.programme_id = NEW.programme_id
          AND assignment.mentor_user_id = NEW.participant_user_id
          AND assignment.status = 'accepted'
      ) THEN
      RAISE EXCEPTION 'A Mentor must accept a programme assignment before membership activation'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_membership_requires_accepted_assignment';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.participant_role = 'mentor' AND NEW.status = 'active'
      AND OLD.status <> 'active'
      AND NOT EXISTS (
        SELECT 1 FROM programme_mentor_assignments assignment
        WHERE assignment.programme_id = NEW.programme_id
          AND assignment.mentor_user_id = NEW.participant_user_id
          AND assignment.status = 'accepted'
      ) THEN
      RAISE EXCEPTION 'A Mentor must accept a programme assignment before membership activation'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_membership_requires_accepted_assignment';
    END IF;
    IF OLD.participant_role = 'mentor' AND OLD.status = 'active' AND NEW.status = 'removed'
      AND EXISTS (
        SELECT 1 FROM programme_mentor_assignments assignment
        WHERE assignment.programme_id = OLD.programme_id
          AND assignment.mentor_user_id = OLD.participant_user_id
          AND assignment.status = 'accepted'
      ) THEN
      RAISE EXCEPTION 'End the accepted Mentor assignment to remove its membership'
        USING ERRCODE = '23514', CONSTRAINT = 'programme_mentor_membership_requires_assignment_end';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER programme_mentor_membership_guard
  BEFORE INSERT OR UPDATE OF status ON programme_participants
  FOR EACH ROW EXECUTE FUNCTION guard_programme_mentor_membership();
