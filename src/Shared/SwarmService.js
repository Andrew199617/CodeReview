/** @import { PerforceService } from '#SRC/Shared/PerforceService.js' */
/** @import { ChangeListInfo } from '#SRC/Shared/ChangeListInfo.js' */

/** @description HTTP status for a request without valid credentials. */
const HTTP_UNAUTHORIZED = 401;

/** @description HTTP status for credentials without access to the resource. */
const HTTP_FORBIDDEN = 403;

/** @description Lifetime of cached Swarm credentials in milliseconds. */
const AUTHORIZATION_CACHE_MS = 60_000;

/** @typedef {{promise: Promise<string>, expiresAt: number}} AuthorizationEntry */

/**
 * @description Converts a Swarm review state such as 'needsReview' to the CodeReviewStates form 'needs_review'.
 * @param {string} state Review state returned by Swarm.
 * @returns {string} Snake-case review state.
 */
export function toCodeReviewState(state)
{
    return String(state).replace(/(?<upper>[A-Z])/g, (...match) => `_${match.at(-1).upper.toLowerCase()}`);
}

/** @description Fetches Swarm reviews using credentials from the active Perforce connection. */
export class SwarmService
{
    /**
     * @description Creates a Swarm client backed by the supplied Perforce connection.
     * @param {PerforceService} perforce Perforce credential provider.
     * @param {(message: string) => void} [reportError] Reports failures; defaults to stderr.
     */
    constructor(perforce, reportError = console.error)
    {
        /**
         * @description Perforce service supplying the current login credentials.
         * @type {PerforceService}
         */
        this._perforce = perforce;

        /**
         * @description Sends distinct failures to the caller's notification or logging handler.
         * @type {(message: string) => void}
         */
        this._reportError = reportError;

        /**
         * @description Cached credential lookup shared by requests on the current connection.
         * @type {AuthorizationEntry | undefined}
         */
        this._swarmAuthorization = undefined;

        /**
         * @description Connection revision associated with cached credentials and notifications.
         * @type {number | undefined}
         */
        this._connectionVersion = undefined;

        /**
         * @description Failures already reported since the last successful Swarm request.
         * @type {Set<string>}
         */
        this._swarmErrors = new Set();
    }

    /**
     * @description Builds Swarm's HTTP authorization header from the active Perforce login.
     * @returns {Promise<string>} HTTP Basic authorization value.
     */
    async _loadSwarmAuthorization()
    {
        const credentials = await this._perforce.getLoginCredentials();
        return `Basic ${Buffer.from(`${credentials.user}:${credentials.loginTicket}`).toString('base64')}`;
    }

    /**
     * @description Loads initial review statuses and continues remaining changelists in background batches.
     * @param {ChangeListInfo[]} result Changelists to enrich with Swarm status.
     * @param {string} [swarmUrl] Swarm base URL, if configured.
     * @param {Function} [onUpdate] Callback after each completed batch.
     * @returns {Promise<void>} Resolves after the initial batch.
     */
    async populateReviews(result, swarmUrl, onUpdate)
    {
        if(swarmUrl && result.length > 0)
        {
            const initialFetchCount = 10;
            const initialBatch = result.slice(0, initialFetchCount);

            await Promise.all(initialBatch.map(cl => this.populateSwarmInfo(cl, swarmUrl)));
            if(onUpdate)
            {
                onUpdate();
            }

            if(result.length > initialFetchCount)
            {
                this._fetchRemainingReviews(result.slice(initialFetchCount), swarmUrl, onUpdate);
            }
        }
    }

    /**
     * @description Fetches Swarm info for a list of changelists in background batches.
     * @param {ChangeListInfo[]} infoList List of changelists to fetch.
     * @param {string} swarmUrl The Swarm URL.
     * @param {Function} [onUpdate] Optional callback to notify when a batch is done.
     * @returns {Promise<void>}
     */
    async _fetchRemainingReviews(infoList, swarmUrl, onUpdate)
    {
        const batchSize = 10;
        for(let i = 0; i < infoList.length; i += batchSize)
        {
            const batch = infoList.slice(i, i + batchSize);
            await Promise.all(batch.map(cl => this.populateSwarmInfo(cl, swarmUrl)));
            if(onUpdate)
            {
                onUpdate();
            }
        }
    }

    /**
     * @description Populates a ChangeListInfo object with Swarm review data.
     * @param {ChangeListInfo} cl The changelist info object.
     * @param {string} swarmUrl The Swarm URL.
     * @returns {Promise<void>}
     */
    async populateSwarmInfo(cl, swarmUrl)
    {
        const changelistNumber = cl.changelistNumber;
        const review = await this.fetchSwarmReview(swarmUrl, changelistNumber);
        if(cl.changelistNumber !== changelistNumber)
        {
            return;
        }

        if(review)
        {
            cl.swarmReviewId = review.id;
            if(review.state)
            {
                cl.codeReviewState = review.state;
            }
        }

        cl.loading = false;
    }

    /**
     * @description Clears credentials and notifications when the Perforce connection changes.
     * @returns {number} Current connection revision.
     */
    _syncConnection()
    {
        const version = this._perforce.getConnectionVersion();
        if(this._connectionVersion !== version)
        {
            this._connectionVersion = version;
            this._swarmAuthorization = undefined;
            this._swarmErrors.clear();
        }

        return version;
    }

    /**
     * @description Shares pending lookups and briefly caches successful credentials.
     * @returns {AuthorizationEntry} Credential lookup with its expiration time.
     */
    _getSwarmAuthorization()
    {
        this._syncConnection();
        if(this._swarmAuthorization && Date.now() < this._swarmAuthorization.expiresAt)
        {
            return this._swarmAuthorization;
        }

        const entry = { promise: undefined, expiresAt: Infinity };
        entry.promise = this._loadAuthorizationEntry(entry);
        this._swarmAuthorization = entry;
        return entry;
    }

    /**
     * @description Loads credentials and updates the cache entry on success or failure.
     * @param {AuthorizationEntry} entry Credential entry being loaded.
     * @returns {Promise<string>} HTTP Basic authorization value.
     */
    async _loadAuthorizationEntry(entry)
    {
        try
        {
            const authorization = await this._loadSwarmAuthorization();
            entry.expiresAt = Date.now() + AUTHORIZATION_CACHE_MS;
            return authorization;
        }
        catch(error)
        {
            this._invalidateAuthorization(entry);
            throw error;
        }
    }

    /**
     * @description Discards a failed entry without evicting a newer credential lookup.
     * @param {AuthorizationEntry} entry Rejected credential entry.
     * @returns {void} Clears the entry if it is still current.
     */
    _invalidateAuthorization(entry)
    {
        if(this._swarmAuthorization === entry)
        {
            this._swarmAuthorization = undefined;
        }
    }

    /**
     * @description Requests a review and retries once with fresh credentials after an unauthorized response.
     * @param {string} url Review API URL.
     * @param {number} version Connection revision at the start of the request.
     * @returns {Promise<Response | undefined>} Response, or undefined when the connection changed.
     */
    async _fetchReviewResponse(url, version)
    {
        const maxAttempts = 2;
        for(let i = 0; i < maxAttempts; i += 1)
        {
            if(version !== this._syncConnection())
            {
                return undefined;
            }

            const entry = this._getSwarmAuthorization();
            const authorization = await entry.promise;
            if(version !== this._syncConnection())
            {
                return undefined;
            }

            const requestOptions = {
                method: 'GET',
                redirect: 'error',
                headers: {
                    Accept: 'application/json',
                    Authorization: authorization
                }
            };

            const response = await fetch(url, requestOptions);
            if(version !== this._syncConnection())
            {
                return undefined;
            }

            if(response.status !== HTTP_UNAUTHORIZED)
            {
                return response;
            }

            this._invalidateAuthorization(entry);
            if(i === maxAttempts - 1)
            {
                return response;
            }

            await response.body?.cancel();
        }
    }

    /**
     * @description Reports each distinct Swarm failure once until a request succeeds.
     * @param {string} message Failure description.
     * @returns {void} Sends a new failure to the configured reporter.
     */
    _reportSwarmError(message)
    {
        if(!this._swarmErrors.has(message))
        {
            this._swarmErrors.add(message);
            this._reportError(message);
        }
    }

    /**
     * @description Reads one page or a specific review for the current connection.
     * @param {string} base Trusted Swarm server.
     * @param {{id?: number, after?: number, project?: string}} query Review or queue filters.
     * @returns {Promise<object>} Swarm v9 response.
     */
    async readReviews(base, query)
    {
        const version = this._syncConnection();
        const url = new URL(`${base.replace(/\/$/, '')}/api/v9/reviews`);
        if(query.id)
        {
            url.pathname += `/${Number(query.id)}`;
        }
        else
        {
            url.searchParams.set('state', 'needsReview');
            url.searchParams.set('max', '500');
            url.searchParams.set('fields', 'id,author,description,projects,state,updated');
            if(query.after)
            {
                url.searchParams.set('after', String(query.after));
            }

            if(query.project)
            {
                url.searchParams.set('project', query.project);
            }
        }

        const response = await this._fetchReviewResponse(url.href, version);
        if(!response?.ok)
        {
            throw new Error('Unable to read Swarm reviews. Check the server and Perforce login.');
        }

        const result = await response.json();
        if(version !== this._syncConnection())
        {
            throw new Error('Perforce connection changed. Refresh reviews.');
        }

        return result;
    }

    /**
     * @description Fetches the review status for a changelist from Swarm.
     * @param {string} swarmUrl The base URL for Swarm.
     * @param {number} changeNum The changelist number.
     * @returns {Promise<{id: number, state: string}|undefined>}
     */
    async fetchSwarmReview(swarmUrl, changeNum)
    {
        if(!swarmUrl || !changeNum)
        {
            return undefined;
        }

        const version = this._syncConnection();
        try
        {
            const url = `${swarmUrl.replace(/\/$/, '')}/api/v9/reviews?change=${changeNum}`;
            const response = await this._fetchReviewResponse(url, version);
            if(!response)
            {
                return undefined;
            }

            if(!response.ok)
            {
                if(response.status === HTTP_UNAUTHORIZED || response.status === HTTP_FORBIDDEN)
                {
                    this._reportSwarmError('Swarm rejected the Perforce login. Run p4 login for the configured server and user, verify that the Swarm URL uses that server and your account has access, then refresh the review view.');
                    return undefined;
                }

                this._reportSwarmError(`Swarm error loading reviews: ${response.statusText || String(response.status)}`);
                return undefined;
            }

            const reviewResponse = await response.json();
            if(version !== this._syncConnection())
            {
                return undefined;
            }

            this._swarmErrors.clear();

            // Expecting { lastSeen: ..., reviews: [ ... ], totalCount }
            if(reviewResponse && Array.isArray(reviewResponse.reviews) && reviewResponse.reviews.length > 0)
            {
                // Take the first one found
                const review = reviewResponse.reviews[0];
                return {
                    id: review.id,
                    state: toCodeReviewState(review.state)
                };
            }
        }
        catch(error)
        {
            if(version === this._syncConnection())
            {
                this._reportSwarmError(`Swarm fetch error: ${error.message || String(error)}`);
            }
        }

        return undefined;
    }
}
