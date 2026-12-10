/** @description Review workflow states assigned to changelists. */
export const CodeReviewStates = {
    NEEDS_REVIEW: 'needs_review',
    APPROVED: 'approved',
    ARCHIVED: 'archived',
    REJECTED: 'rejected',
    NEEDS_REVISION: 'needs_revision'
};

/** @description Perforce submission states assigned to changelists. */
export const SubmitStates = {
    PENDING: 'pending',
    SUBMITTED: 'submitted'
};

/**
 * @typedef {Object} ChangeListFields
 * @property {number} changelistNumber The changelist number.
 * @property {string} [description] The description of the changelist.
 * @property {Array<string>} [files] The list of files in the changelist.
 * @property {string} [submitState] The submit state of the changelist.
 * @property {string} [date] The date of the changelist.
 * @property {string} [codeReviewState] The code review state of the changelist.
 * @property {number} [swarmReviewId] The associated Swarm review ID, if any.
 */
/** Represents the information related to a change list. */
export class ChangeListInfo
{
    /** @param {ChangeListFields} fields Changelist number and optional details. */
    constructor({
        changelistNumber,
        description = '',
        files = undefined,
        submitState = SubmitStates.PENDING,
        date = '',
        codeReviewState = CodeReviewStates.NEEDS_REVIEW,
        swarmReviewId = undefined
    })
    {
        this.changelistNumber = changelistNumber;
        this.description = description;
        this.files = files;
        this.submitState = submitState;
        this.date = date;
        this.codeReviewState = codeReviewState;
        this.swarmReviewId = swarmReviewId;
        this.loading = true;
    }
}
